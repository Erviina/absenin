import { db } from "../src/db";
import { sql } from "drizzle-orm";

async function migrateCompanyStatus() {
  console.log("Menjalankan migrasi kolom status perusahaan (is_active, deactivated_at, deactivated_reason)...");

  await db.execute(sql`
    ALTER TABLE companies
      ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
      ADD COLUMN IF NOT EXISTS deactivated_at TIMESTAMPTZ NULL,
      ADD COLUMN IF NOT EXISTS deactivated_reason TEXT NULL;
  `);

  const check = await db.execute(sql`
    SELECT column_name, data_type, is_nullable, column_default
    FROM information_schema.columns
    WHERE table_name = 'companies'
      AND column_name IN ('is_active', 'deactivated_at', 'deactivated_reason')
    ORDER BY column_name;
  `);

  console.log("✓ Kolom berhasil diverifikasi:", check.rows);
  process.exit(0);
}

migrateCompanyStatus().catch((err) => {
  console.error("❌ Migrasi gagal:", err);
  process.exit(1);
});
