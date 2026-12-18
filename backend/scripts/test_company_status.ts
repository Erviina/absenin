import express from "express";
import jwt from "jsonwebtoken";
import companiesRouter from "../src/routes/companies";
import joinRequestsRouter from "../src/routes/join-requests";
import { db } from "../src/db";
import { sql } from "drizzle-orm";

const JWT_SECRET = process.env.JWT_SECRET || "default_jwt_secret";

async function main() {
  console.log("=== TEST FITUR NONAKTIF PERUSAHAAN SEMENTARA (KHUSUS OWNER) ===\n");

  const app = express();
  app.use(express.json());
  app.use("/api/companies", companiesRouter);
  app.use("/api/company/join-requests", joinRequestsRouter);

  const server = app.listen(0);
  const port = (server.address() as any).port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Cari 1 perusahaan yang memiliki Owner & anggota non-owner
  const sampleRes = await db.execute(sql`
    SELECT c.id as company_id, c.name, c.join_code,
           owner_cm.profile_id as owner_id, owner_p.email as owner_email,
           non_cm.profile_id as member_id, non_p.email as member_email, non_cm.role as member_role
    FROM companies c
    JOIN company_members owner_cm ON owner_cm.company_id = c.id AND owner_cm.role = 'owner' AND owner_cm.status = 'active' AND owner_cm.deleted_at IS NULL
    JOIN profiles owner_p ON owner_p.id = owner_cm.profile_id
    JOIN company_members non_cm ON non_cm.company_id = c.id AND non_cm.role != 'owner' AND non_cm.status = 'active' AND non_cm.deleted_at IS NULL
    JOIN profiles non_p ON non_p.id = non_cm.profile_id
    WHERE c.deleted_at IS NULL AND COALESCE(c.is_active, true) = true
    LIMIT 1;
  `);

  if (sampleRes.rows.length === 0) {
    throw new Error("Tidak ditemukan perusahaan aktif dengan Owner untuk pengujian.");
  }

  const row = sampleRes.rows[0] as any;
  const ownerToken = jwt.sign({ sub: row.owner_id, email: row.owner_email }, JWT_SECRET, { expiresIn: "10m" });

  try {
    // 1. Uji RBAC: Non-owner harus ditolak 403
    if (row.member_id) {
      const memberToken = jwt.sign({ sub: row.member_id, email: row.member_email }, JWT_SECRET, { expiresIn: "10m" });
      const resNonOwner = await fetch(`${baseUrl}/api/companies/me/status`, {
        method: "PATCH",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${memberToken}`,
          "x-company-id": row.company_id,
        },
        body: JSON.stringify({ is_active: false, reason: "Coba nonaktif bukan owner" }),
      });
      if (resNonOwner.status !== 403) {
        throw new Error(`FAIL: Non-owner (${row.member_role}) seharusnya 403, diterima ${resNonOwner.status}`);
      }
      console.log(`✓ PASS [1/4]: Non-owner (${row.member_role}) ditolak 403 Forbidden.`);
    } else {
      console.log("ℹ SKIP [1/4]: Tidak ada member non-owner pada sampel perusahaan.");
    }

    // 2. Uji Owner menonaktifkan perusahaan sementara
    const resDeactivate = await fetch(`${baseUrl}/api/companies/me/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerToken}`,
        "x-company-id": row.company_id,
      },
      body: JSON.stringify({ is_active: false, reason: "Libur operasional sementara" }),
    });
    const jsonDeactivate = await resDeactivate.json();
    if (resDeactivate.status !== 200 || jsonDeactivate.data?.is_active !== false || !jsonDeactivate.data?.deactivated_at) {
      throw new Error(`FAIL: Deaktivasi oleh Owner gagal: ${JSON.stringify(jsonDeactivate)}`);
    }
    console.log(`✓ PASS [2/4]: Owner berhasil menonaktifkan sementara (${row.name}), alasan tersimpan.`);

    // 3. Uji Join Request ditolak saat perusahaan nonaktif
    if (row.join_code) {
      const resJoin = await fetch(`${baseUrl}/api/company/join-requests`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${ownerToken}`,
        },
        body: JSON.stringify({ join_code: row.join_code }),
      });
      const jsonJoin = await resJoin.json();
      if (resJoin.status !== 400 || !String(jsonJoin.message).toLowerCase().includes("dinonaktifkan")) {
        throw new Error(`FAIL: Join request saat perusahaan nonaktif seharusnya 400, diterima ${resJoin.status}: ${jsonJoin.message}`);
      }
      console.log("✓ PASS [3/4]: Join request otomatis ditolak saat perusahaan nonaktif sementara.");
    }

    // 4. Uji Owner mengaktifkan kembali perusahaan
    const resReactivate = await fetch(`${baseUrl}/api/companies/me/status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${ownerToken}`,
        "x-company-id": row.company_id,
      },
      body: JSON.stringify({ is_active: true }),
    });
    const jsonReactivate = await resReactivate.json();
    if (
      resReactivate.status !== 200 ||
      jsonReactivate.data?.is_active !== true ||
      jsonReactivate.data?.deactivated_at !== null ||
      jsonReactivate.data?.deactivated_reason !== null
    ) {
      throw new Error(`FAIL: Reaktivasi oleh Owner gagal: ${JSON.stringify(jsonReactivate)}`);
    }
    console.log("✓ PASS [4/4]: Owner berhasil mengaktifkan kembali perusahaan & membersihkan status nonaktif.");

    console.log("\n=== SEMUA PENGUJIAN BERHASIL (4/4) ===");
  } finally {
    // Pastikan perusahaan kembali aktif jika terjadi error di tengah tes
    await db.execute(sql`
      UPDATE companies SET is_active = true, deactivated_at = NULL, deactivated_reason = NULL WHERE id = ${row.company_id}
    `);
    server.close();
  }
}

main()
  .then(() => {
    setTimeout(() => process.exit(0), 100);
  })
  .catch((err) => {
    console.error("❌ TEST FAILED:", err);
    setTimeout(() => process.exit(1), 100);
  });
