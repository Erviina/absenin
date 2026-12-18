import fs from "fs";
import path from "path";
import { db } from "../src/db";
import { attendances } from "../src/db/schema";
import { sql } from "drizzle-orm";
import { uploadAttendancePhoto } from "../src/utils/storage";

const PROFILE_ID = "25422327-985f-4144-89fd-adf556ddf1a4";
const COMPANY_ID = "08797187-44e1-427c-9353-7f9c9a54e196";

const WFO_ADDRESS =
  "PT Telekomunikasi Indonesia, Jalan Japati, Sadang Serang, Coblong, Bandung City, West Java, 40133, Indonesia";
const WFO_LAT = -6.89844;
const WFO_LNG = 107.61975;

const WFH_ADDRESS =
  "Jl. Dr. Setiabudi, Isola, Sukasari, Kota Bandung, Jawa Barat, 40154, Indonesia";
const WFH_LAT = -6.86112;
const WFH_LNG = 107.59432;

function randInt(min: number, max: number): number {
  return Math.floor(Math.random() * (max - min + 1)) + min;
}

function jitterCoord(base: number, maxDelta = 0.00004): string {
  const delta = (Math.random() * 2 - 1) * maxDelta;
  return (base + delta).toFixed(8);
}

/**
 * Create a Date representing YYYY-MM-DD HH:mm:ss in WIB (UTC+7).
 */
function makeWibDate(year: number, month1Based: number, day: number, hour: number, minute: number, second: number): Date {
  const y = String(year).padStart(4, "0");
  const m = String(month1Based).padStart(2, "0");
  const d = String(day).padStart(2, "0");
  const hh = String(hour).padStart(2, "0");
  const mm = String(minute).padStart(2, "0");
  const ss = String(second).padStart(2, "0");
  return new Date(`${y}-${m}-${d}T${hh}:${mm}:${ss}+07:00`);
}

async function main() {
  console.log("=== SEED KEHADIRAN SHAKILA AULIA (Magang Telkom Indonesia UPI 2026) ===");

  // 1. Read & upload foto/camera.png to Supabase Storage
  const photoPath = path.resolve(__dirname, "../../foto/camera.png");
  if (!fs.existsSync(photoPath)) {
    throw new Error(`Foto tidak ditemukan di: ${photoPath}`);
  }
  const photoBuffer = fs.readFileSync(photoPath);
  const photoUrl = await uploadAttendancePhoto(photoBuffer, "image/png", COMPANY_ID, PROFILE_ID);
  console.log(`✓ Foto berhasil diunggah ke Storage: ${photoUrl}`);

  // 2. Fetch existing attendance dates for this user & company to prevent duplicates
  const existingRes = await db.execute(sql`
    SELECT TO_CHAR(check_in_time AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD') as att_date
    FROM attendances
    WHERE profile_id = ${PROFILE_ID}
      AND company_id = ${COMPANY_ID}
      AND deleted_at IS NULL;
  `);
  const existingDates = new Set<string>(existingRes.rows.map((r: any) => String(r.att_date)));
  console.log(`ℹ Tanggal yang sudah ada (${existingDates.size}):`, Array.from(existingDates).sort().join(", "));

  // 3. Iterate weekdays (Mon–Fri) from 2026-10-30 through 2026-12-18 (inclusive)
  const start = new Date("2026-10-30T00:00:00+07:00");
  const end = new Date("2026-12-18T00:00:00+07:00");

  const recordsToInsert: (typeof attendances.$inferInsert)[] = [];
  const skippedExisting: string[] = [];

  for (let cur = new Date(start); cur <= end; cur.setDate(cur.getDate() + 1)) {
    const year = cur.getFullYear();
    const month = cur.getMonth() + 1;
    const day = cur.getDate();
    const dow = cur.getDay(); // 0=Sun, 1=Mon, 2=Tue, 3=Wed, 4=Thu, 5=Fri, 6=Sat

    // Skip weekend (Sabtu & Minggu)
    if (dow === 0 || dow === 6) continue;

    const dateKey = `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
    if (existingDates.has(dateKey)) {
      skippedExisting.push(dateKey);
      continue;
    }

    // Rabu (dow === 3) -> WFH, lainnya -> WFO
    const isWednesday = dow === 3;
    const workMode: "WFH" | "WFO" = isWednesday ? "WFH" : "WFO";

    // Check-in natural acak antara 08:00 - 08:20 WIB
    const inMin = randInt(0, 20);
    const inSec = randInt(0, 59);
    const checkInTime = makeWibDate(year, month, day, 8, inMin, inSec);

    // Check-out natural acak antara 16:30 - 17:10 WIB
    const outTotalMin = randInt(16 * 60 + 30, 17 * 60 + 10);
    const outHour = Math.floor(outTotalMin / 60);
    const outMin = outTotalMin % 60;
    const outSec = randInt(0, 59);
    const checkOutTime = makeWibDate(year, month, day, outHour, outMin, outSec);

    const address = isWednesday ? WFH_ADDRESS : WFO_ADDRESS;
    const baseLat = isWednesday ? WFH_LAT : WFO_LAT;
    const baseLng = isWednesday ? WFH_LNG : WFO_LNG;

    recordsToInsert.push({
      profile_id: PROFILE_ID,
      company_id: COMPANY_ID,
      work_mode: workMode,
      check_in_time: checkInTime,
      check_in_latitude: jitterCoord(baseLat),
      check_in_longitude: jitterCoord(baseLng),
      check_in_address: address,
      check_in_photo_url: photoUrl,
      check_out_time: checkOutTime,
      check_out_latitude: jitterCoord(baseLat),
      check_out_longitude: jitterCoord(baseLng),
      check_out_address: address,
      check_out_photo_url: photoUrl,
      created_at: checkInTime,
      updated_at: checkOutTime,
      created_by: PROFILE_ID,
      updated_by: PROFILE_ID,
    });
  }

  console.log(`ℹ Akan memasukkan ${recordsToInsert.length} data kehadiran baru (melewati ${skippedExisting.length} tanggal yang sudah ada: ${skippedExisting.join(", ")}).`);

  if (recordsToInsert.length > 0) {
    await db.insert(attendances).values(recordsToInsert);
    console.log(`✓ Berhasil memasukkan ${recordsToInsert.length} record kehadiran.`);
  }

  // 4. Verifikasi hasil di database
  const verifyRes = await db.execute(sql`
    SELECT
      TO_CHAR(check_in_time AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM-DD (Dy)') as tanggal,
      work_mode,
      TO_CHAR(check_in_time AT TIME ZONE 'Asia/Jakarta', 'HH24:MI:SS') as jam_masuk,
      TO_CHAR(check_out_time AT TIME ZONE 'Asia/Jakarta', 'HH24:MI:SS') as jam_keluar
    FROM attendances
    WHERE profile_id = ${PROFILE_ID}
      AND company_id = ${COMPANY_ID}
      AND deleted_at IS NULL
      AND DATE(check_in_time AT TIME ZONE 'Asia/Jakarta') >= '2026-10-30'
      AND DATE(check_in_time AT TIME ZONE 'Asia/Jakarta') <= '2026-12-18'
    ORDER BY check_in_time ASC;
  `);

  console.log(`\n=== VERIFIKASI DATA KEHADIRAN (30 Okt - 18 Des 2026): Total ${verifyRes.rows.length} hari ===`);
  for (const r of verifyRes.rows as any[]) {
    console.log(`${r.tanggal} | ${r.work_mode} | Masuk: ${r.jam_masuk} WIB | Keluar: ${r.jam_keluar ?? "-"} WIB`);
  }

  process.exit(0);
}

main().catch((err) => {
  console.error("❌ Gagal:", err);
  process.exit(1);
});
