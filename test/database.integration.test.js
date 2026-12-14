import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import pg from "pg";
import { test } from "node:test";
import { applyMigrations, getMigrationStatus } from "../scripts/database.js";
import { seedLocalMarketplace } from "../scripts/seed.js";

const { Pool } = pg;
const testDatabaseUrl = process.env.TEST_DATABASE_URL;

async function assertConstraintViolation(client, constraint, operation) {
  await client.query("SAVEPOINT constraint_probe");
  let failure;
  try {
    await operation();
  } catch (error) {
    failure = error;
  }
  await client.query("ROLLBACK TO SAVEPOINT constraint_probe");
  await client.query("RELEASE SAVEPOINT constraint_probe");
  assert.ok(failure, `Expected ${constraint} to reject the write.`);
  assert.equal(failure.constraint, constraint);
}

test(
  "PostgreSQL baseline applies and enforces marketplace constraints",
  { skip: testDatabaseUrl ? false : "Set TEST_DATABASE_URL to run real PostgreSQL integration checks." },
  async () => {
    const databaseUrl = new URL(testDatabaseUrl);
    const databaseName = decodeURIComponent(databaseUrl.pathname.slice(1));
    assert.ok(
      databaseName.toLowerCase().includes("test"),
      "TEST_DATABASE_URL must target a database whose name contains 'test'.",
    );

    const pool = new Pool({ connectionString: testDatabaseUrl });
    const client = await pool.connect();
    const schema = `nmh_test_${randomUUID().replace(/-/g, "")}`;
    let transactionStarted = false;
    try {
      await client.query(`CREATE SCHEMA "${schema}"`);
      await client.query(`SET search_path TO "${schema}"`);
      await applyMigrations(client);
      assert.deepEqual(
        (await getMigrationStatus(client)).map(({ version, status }) => [version, status]),
        [["001", "applied"]],
      );

      await client.query("BEGIN");
      transactionStarted = true;
      await seedLocalMarketplace(client);
      const expectedSeedCounts = {
        users: 4,
        userRoles: 4,
        shops: 2,
        listings: 5,
        inventory: 5,
        orders: 2,
        orderItems: 2,
        idempotency: 2,
        outbox: 2,
        notifications: 3,
      };
      const countQuery = `
        SELECT
          (SELECT count(*)::int FROM users) AS users,
          (SELECT count(*)::int FROM user_roles) AS "userRoles",
          (SELECT count(*)::int FROM shops) AS shops,
          (SELECT count(*)::int FROM listings) AS listings,
          (SELECT count(*)::int FROM inventory) AS inventory,
          (SELECT count(*)::int FROM orders) AS orders,
          (SELECT count(*)::int FROM order_items) AS "orderItems",
          (SELECT count(*)::int FROM order_idempotency) AS idempotency,
          (SELECT count(*)::int FROM outbox_events) AS outbox,
          (SELECT count(*)::int FROM notification_deliveries) AS notifications
      `;
      const firstSeedCounts = (await client.query(countQuery)).rows[0];
      assert.deepEqual(firstSeedCounts, expectedSeedCounts);
      const emptyAvailability = await client.query(`
        SELECT listings.title
        FROM listings JOIN inventory ON inventory.listing_id = listings.id
        WHERE inventory.on_hand_qty - inventory.reserved_qty = 0
      `);
      assert.deepEqual(emptyAvailability.rows, [{ title: "Wildflower honey" }]);
      const sellerCount = await client.query(
        "SELECT count(DISTINCT seller_user_id)::int AS count FROM listings",
      );
      assert.equal(sellerCount.rows[0].count, 2);
      const sampleStatuses = await client.query(`
        SELECT
          (SELECT array_agg(DISTINCT status ORDER BY status) FROM orders) AS orders,
          (SELECT array_agg(DISTINCT outcome_state ORDER BY outcome_state)
             FROM order_idempotency) AS idempotency,
          (SELECT array_agg(DISTINCT status ORDER BY status)
             FROM notification_deliveries) AS notifications
      `);
      assert.deepEqual(sampleStatuses.rows[0], {
        orders: ["confirmed", "fulfilling"],
        idempotency: ["completed", "rejected"],
        notifications: ["delivered", "queued", "retryable"],
      });
      await client.query(
        "UPDATE inventory SET on_hand_qty = 99 WHERE listing_id = '30000000-0000-4000-8000-000000000001'",
      );
      await seedLocalMarketplace(client);
      assert.deepEqual((await client.query(countQuery)).rows[0], firstSeedCounts);
      const restoredStock = await client.query(
        "SELECT on_hand_qty, reserved_qty FROM inventory WHERE listing_id = '30000000-0000-4000-8000-000000000001'",
      );
      assert.deepEqual(restoredStock.rows, [{ on_hand_qty: 12, reserved_qty: 2 }]);

      const userA = randomUUID();
      const userB = randomUUID();
      const shopA = randomUUID();
      const shopB = randomUUID();
      const listingA = randomUUID();
      const listingB = randomUUID();
      const orderA = randomUUID();
      const orderB = randomUUID();
      const now = new Date();
      await client.query(
        `INSERT INTO users (id, email, display_name) VALUES
         ($1, 'seller-a@example.test', 'Seller A'),
         ($2, 'seller-b@example.test', 'Seller B')`,
        [userA, userB],
      );
      await client.query(
        `INSERT INTO shops (id, owner_user_id, slug, name, status) VALUES
         ($1, $2, 'seller-a', 'Seller A Shop', 'active'),
         ($3, $4, 'seller-b', 'Seller B Shop', 'active')`,
        [shopA, userA, shopB, userB],
      );
      await client.query(
        `INSERT INTO listings
         (id, shop_id, seller_user_id, slug, title, unit_price, currency, status)
         VALUES ($1, $2, $3, 'item-a', 'Item A', 1.00, 'USD', 'published'),
                ($4, $5, $6, 'item-b', 'Item B', 2.00, 'USD', 'published')`,
        [listingA, shopA, userA, listingB, shopB, userB],
      );

      await assertConstraintViolation(client, "listings_shop_owner_fk", () =>
        client.query(
          `INSERT INTO listings
           (id, shop_id, seller_user_id, slug, title, unit_price, currency)
           VALUES ($1, $2, $3, 'mismatch', 'Mismatch', 1.00, 'USD')`,
          [randomUUID(), shopA, userB],
        ),
      );
      await assertConstraintViolation(client, "inventory_on_hand_nonnegative", () =>
        client.query(
          "INSERT INTO inventory (listing_id, on_hand_qty) VALUES ($1, -1)",
          [listingA],
        ),
      );
      await client.query(
        "INSERT INTO inventory (listing_id, on_hand_qty, reserved_qty) VALUES ($1, 2, 1)",
        [listingA],
      );
      await assertConstraintViolation(client, "inventory_reserved_within_on_hand", () =>
        client.query(
          "UPDATE inventory SET reserved_qty = 3 WHERE listing_id = $1",
          [listingA],
        ),
      );

      await client.query(
        `INSERT INTO orders
         (id, public_reference, customer_user_id, shop_id, status, currency)
         VALUES ($1, 'NMH-TEST-REFERENCE', $2, $3, 'confirmed', 'USD')`,
        [orderA, userB, shopA],
      );
      await assertConstraintViolation(client, "orders_public_reference_uq", () =>
        client.query(
          `INSERT INTO orders
           (id, public_reference, customer_user_id, shop_id, status, currency)
           VALUES ($1, 'NMH-TEST-REFERENCE', $2, $3, 'confirmed', 'USD')`,
          [orderB, userB, shopA],
        ),
      );
      await assertConstraintViolation(client, "order_items_listing_shop_fk", () =>
        client.query(
          `INSERT INTO order_items
           (id, order_id, shop_id, listing_id, listing_title_snapshot,
            quantity, unit_price_snapshot)
           VALUES ($1, $2, $3, $4, 'Item B', 1, 2.00)`,
          [randomUUID(), orderA, shopA, listingB],
        ),
      );
      await assertConstraintViolation(client, "order_history_transition_allowed", () =>
        client.query(
          `INSERT INTO order_state_history
           (id, order_id, from_status, to_status)
           VALUES ($1, $2, 'confirmed', 'fulfilled')`,
          [randomUUID(), orderA],
        ),
      );
      await client.query(
        `INSERT INTO order_idempotency
         (id, customer_user_id, idempotency_key, request_hash, outcome_state,
          created_at, expires_at)
         VALUES ($1, $2, 'same-key', decode('01', 'hex'), 'processing', $3, $3::timestamptz + interval '30 days')`,
        [randomUUID(), userB, now],
      );
      await assertConstraintViolation(client, "order_idempotency_scope_uq", () =>
        client.query(
          `INSERT INTO order_idempotency
           (id, customer_user_id, idempotency_key, request_hash, outcome_state,
            created_at, expires_at)
           VALUES ($1, $2, 'same-key', decode('02', 'hex'), 'processing', $3, $3::timestamptz + interval '30 days')`,
          [randomUUID(), userB, now],
        ),
      );
      await client.query("ROLLBACK");
      transactionStarted = false;
    } finally {
      if (transactionStarted) {
        await client.query("ROLLBACK");
      }
      await client.query("RESET search_path");
      await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`);
      client.release();
      await pool.end();
    }
  },
);
