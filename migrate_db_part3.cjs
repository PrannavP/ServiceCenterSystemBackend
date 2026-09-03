const { Pool } = require('pg');
require('dotenv').config();

const pool = new Pool({
    connectionString: process.env.DATABASE_URL
});

const migrate = async () => {
    try {
        console.log("Adding force_password_change column to app.tbl_user...");
        await pool.query(`
            ALTER TABLE app.tbl_user 
            ADD COLUMN IF NOT EXISTS force_password_change BOOLEAN DEFAULT FALSE;
        `);
        console.log("Migration successful!");
    } catch (err) {
        console.error("Migration failed:", err);
    } finally {
        pool.end();
    }
};

migrate();
