require("dotenv").config();
const { Pool } = require("pg");

const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});

async function runMigration() {
    const client = await pool.connect();
    try {
        console.log("Starting Phase 5 DB Migration: True Multi-Tenancy...");
        await client.query("BEGIN");

        // 1. Add masteradmin to user_type enum (this cannot run inside a transaction block if it doesn't already exist, 
        // but in postgres 12+ it can. Just to be safe, we will commit first for enum addition or catch if exists).
        
        // Actually, ALTER TYPE ... ADD VALUE cannot be executed inside a transaction block.
        // So we commit the BEGIN, do it, and start a new transaction.
        await client.query("COMMIT");
        
        try {
            console.log("Adding 'masteradmin' to app.user_type ENUM...");
            await client.query(`ALTER TYPE app.user_type ADD VALUE 'masteradmin';`);
        } catch (enumErr) {
            if (enumErr.code === '42710') { // duplicate_object
                console.log("Value 'masteradmin' already exists in ENUM.");
            } else {
                throw enumErr;
            }
        }

        await client.query("BEGIN");

        // 2. Add service_center_id to tbl_user
        console.log("Adding service_center_id to app.tbl_user...");
        await client.query(`
            ALTER TABLE app.tbl_user 
            ADD COLUMN IF NOT EXISTS service_center_id INT;
        `);

        // 3. Upgrade user id 1 to masteradmin
        console.log("Upgrading user id=1 to masteradmin...");
        await client.query(`
            UPDATE app.tbl_user 
            SET user_type = 'masteradmin', service_center_id = 1 
            WHERE id = 1;
        `);
        
        // 4. For any existing users that are not masteradmin, assign them their own ID as service_center_id 
        // to treat them as their own centers temporarily.
        console.log("Migrating existing service centers...");
        await client.query(`
            UPDATE app.tbl_user 
            SET service_center_id = id 
            WHERE service_center_id IS NULL;
        `);

        await client.query("COMMIT");
        console.log("Phase 5 Migration successful!");
    } catch (err) {
        await client.query("ROLLBACK");
        console.error("Migration failed:", err);
    } finally {
        client.release();
        await pool.end();
    }
}

runMigration();
