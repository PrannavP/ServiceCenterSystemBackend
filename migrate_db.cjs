require('dotenv').config();
const { Pool } = require('pg');

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  connectionTimeoutMillis: 10000,
});

async function migrateDb() {
  try {
    const client = await pool.connect();
    console.log('Connected to postgres database.');

    await client.query(`
      ALTER TABLE app.tbl_user
      ADD COLUMN IF NOT EXISTS reset_token VARCHAR(255),
      ADD COLUMN IF NOT EXISTS reset_token_expires TIMESTAMP;
    `);
    
    console.log('Migration successful: Added reset_token and reset_token_expires to app.tbl_user.');
    
    client.release();
  } catch (err) {
    console.error('Error:', err.message);
  } finally {
    await pool.end();
  }
}

migrateDb();
