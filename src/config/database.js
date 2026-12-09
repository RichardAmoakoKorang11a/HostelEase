const sqlite3 = require('sqlite3').verbose();
const path = require('path');
const fs = require('fs');

/**
 * HostelEase SQLite Database Configuration & Persistence Layer
 * Relational schema initialization, constraints, and seed data management.
 */

const dbPath = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
    : path.resolve(__dirname, '../../hostelease.db');
const db = new sqlite3.Database(dbPath);

const run = (sql, params = []) => new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
        err ? reject(err) : resolve({ lastID: this.lastID, changes: this.changes });
    });
});

const get = (sql, params = []) => new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => err ? reject(err) : resolve(row));
});

const all = (sql, params = []) => new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => err ? reject(err) : resolve(rows));
});

const exec = (sql) => new Promise((resolve, reject) => {
    db.exec(sql, (err) => err ? reject(err) : resolve());
});

async function initializeDatabase() {
    await run("PRAGMA foreign_keys = ON;");

    const schemaPath = path.resolve(__dirname, '../models/schema.sql');
    if (fs.existsSync(schemaPath)) {
        const schemaSql = fs.readFileSync(schemaPath, 'utf8');
        await exec(schemaSql);
    }

    // Seed default hostels and rooms sequentially using returned IDs to prevent FK race conditions
    const hostelCount = await get("SELECT COUNT(*) as count FROM hostels");
    if (!hostelCount || hostelCount.count === 0) {
        const akuafo = await run(
            "INSERT INTO hostels (name, campus_location, gender_type) VALUES ('Akuafo Hall', 'Main Campus', 'MIXED')"
        );
        const commonwealth = await run(
            "INSERT INTO hostels (name, campus_location, gender_type) VALUES ('Commonwealth Hall', 'Upper Hill', 'MALE')"
        );
        const volta = await run(
            "INSERT INTO hostels (name, campus_location, gender_type) VALUES ('Volta Hall', 'Lower Campus', 'FEMALE')"
        );

        await run(
            "INSERT INTO rooms (hostel_id, room_number, capacity, price_per_semester, status) VALUES (?, 'Room 101', 1, 1500.00, 'AVAILABLE')",
            [akuafo.lastID]
        );
        await run(
            "INSERT INTO rooms (hostel_id, room_number, capacity, price_per_semester, status) VALUES (?, 'Room 102', 1, 1500.00, 'AVAILABLE')",
            [akuafo.lastID]
        );
        await run(
            "INSERT INTO rooms (hostel_id, room_number, capacity, price_per_semester, status) VALUES (?, 'Room 205', 1, 1800.00, 'AVAILABLE')",
            [commonwealth.lastID]
        );
        await run(
            "INSERT INTO rooms (hostel_id, room_number, capacity, price_per_semester, status) VALUES (?, 'Room 312', 1, 1600.00, 'AVAILABLE')",
            [volta.lastID]
        );
    }

    // Remove old placeholder user only if not referenced by existing bookings/appointments
    await run(
        `DELETE FROM users
         WHERE student_id = '10928374'
           AND id NOT IN (SELECT user_id FROM bookings)
           AND id NOT IN (SELECT user_id FROM appointments)`
    );

    // Seed all 6 Group 2 members
    const group2Members = [
        ['5240101411', 'Osei Sarfo Raphael', '5240101411@campus.edu', '+233240000001', 'STUDENT'],
        ['5240101412', 'Adjei Douglas', '5240101412@campus.edu', '+233240000002', 'STUDENT'],
        ['5240101413', 'Richard Amoako Korang', 'ramoako300@gmail.com', '+233551430412', 'LEAD_DEV'],
        ['5240101414', 'Ibrahim Mohammed', '5240101414@campus.edu', '+233240000004', 'STUDENT'],
        ['5240101415', 'Sandra Otu', '5240101415@campus.edu', '+233240000005', 'STUDENT'],
        ['5240101416', 'Stephen Diab Junior', '5240101416@campus.edu', '+233240000006', 'STUDENT']
    ];

    for (const [id, name, email, phone, role] of group2Members) {
        await run(
            `INSERT INTO users (student_id, full_name, email, phone, role) 
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(student_id) DO UPDATE SET full_name = excluded.full_name, email = excluded.email, phone = excluded.phone, role = excluded.role`,
            [id, name, email, phone, role]
        );
    }

    // Auto-release any expired room locks on database initialization
    await run(
        `UPDATE rooms SET status = 'AVAILABLE', lock_expires_at = NULL 
         WHERE status = 'LOCKED' AND lock_expires_at IS NOT NULL AND lock_expires_at < ?`,
        [new Date().toISOString()]
    );
}

const initPromise = initializeDatabase().catch((err) => {
    console.error("Database initialization error:", err);
    throw err;
});

module.exports = {
    ready: initPromise,
    get,
    all,
    run,
    healthCheck: async () => {
        await initPromise;
        const row = await get("SELECT 1 as healthy");
        return Boolean(row && row.healthy === 1);
    }
};
