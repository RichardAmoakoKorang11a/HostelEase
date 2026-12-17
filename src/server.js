const express = require('express');
const cors = require('cors');
const path = require('path');
require('dotenv').config();

const db = require('./config/database');
const paymentGateway = require('./services/paymentGateway');
const smsService = require('./services/smsService');
const emailService = require('./services/emailService');
const BookingService = require('./services/bookingService');

const app = express();
const bookingService = new BookingService(db, paymentGateway, smsService, emailService);

app.use(cors());
app.use(express.json());
app.use(express.static(path.join(__dirname, '../public')));
app.use('/docs', express.static(path.join(__dirname, '../docs')));

// List all hostels
app.get('/api/hostels', async (req, res) => {
    try {
        const hostels = await db.all(`SELECT * FROM hostels ORDER BY name ASC`);
        res.json(hostels);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Add a new hostel (Create)
app.post('/api/hostels', async (req, res) => {
    try {
        const { name, campus_location, gender_type } = req.body;
        if (!name || !campus_location) {
            return res.status(400).json({ error: "Hostel name and campus location are required." });
        }
        const validGenders = ['MALE', 'FEMALE', 'MIXED'];
        const cleanGender = validGenders.includes(gender_type) ? gender_type : 'MIXED';
        const result = await db.run(
            `INSERT INTO hostels (name, campus_location, gender_type) VALUES (?, ?, ?)`,
            [name.trim(), campus_location.trim(), cleanGender]
        );
        const created = await db.get(`SELECT * FROM hostels WHERE id = ?`, [result.lastID]);
        res.status(201).json(created);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Edit an existing hostel (Update)
app.put('/api/hostels/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { name, campus_location, gender_type } = req.body;
        if (!name || !campus_location) {
            return res.status(400).json({ error: "Hostel name and campus location are required." });
        }
        const validGenders = ['MALE', 'FEMALE', 'MIXED'];
        const cleanGender = validGenders.includes(gender_type) ? gender_type : 'MIXED';
        const result = await db.run(
            `UPDATE hostels SET name = ?, campus_location = ?, gender_type = ? WHERE id = ?`,
            [name.trim(), campus_location.trim(), cleanGender, id]
        );
        if (result.changes === 0) {
            return res.status(404).json({ error: "Hostel not found." });
        }
        const updated = await db.get(`SELECT * FROM hostels WHERE id = ?`, [id]);
        res.json(updated);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Delete a hostel and its dependent rooms/bookings/payments/appointments (Delete)
app.delete('/api/hostels/:id', async (req, res) => {
    try {
        const { id } = req.params;
        await db.run(`DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE room_id IN (SELECT id FROM rooms WHERE hostel_id = ?))`, [id]);
        await db.run(`DELETE FROM bookings WHERE room_id IN (SELECT id FROM rooms WHERE hostel_id = ?)`, [id]);
        await db.run(`DELETE FROM appointments WHERE hostel_id = ?`, [id]);
        await db.run(`DELETE FROM rooms WHERE hostel_id = ?`, [id]);
        const result = await db.run(`DELETE FROM hostels WHERE id = ?`, [id]);
        if (result.changes === 0) {
            return res.status(404).json({ error: "Hostel not found." });
        }
        res.json({ message: "Hostel deleted successfully." });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

function isAuthorizedAdmin(user) {
    return Boolean(user && (user.role === 'LEAD_DEV' || user.role === 'ADMIN' || user.student_id === '5240101413'));
}

// List all registered students / users
app.get('/api/users', async (req, res) => {
    try {
        const users = await db.all(`SELECT id, student_id, full_name, email, phone, role FROM users ORDER BY student_id ASC`);
        res.json(users);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// List pending admin access requests
app.get('/api/users/pending-admins', async (req, res) => {
    try {
        const pending = await db.all(
            `SELECT id, student_id, full_name, email, phone, role, created_at
             FROM users
             WHERE role = 'PENDING_ADMIN'
             ORDER BY created_at DESC`
        );
        res.json(pending);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Register a new student or admin account (Admin requests require Lead Admin approval)
app.post('/api/users/register', async (req, res) => {
    try {
        const { full_name, student_id, email, phone, role } = req.body;
        if (!full_name || !email) {
            return res.status(400).json({ error: "Full name and email address are required." });
        }
        const cleanEmail = email.trim().toLowerCase();
        const cleanId = (student_id && student_id.trim()) || `STU${Date.now().toString().slice(-6)}`;
        const cleanPhone = (phone && phone.trim()) || '+233240000000';
        const requestedAdmin = role === 'ADMIN';
        const cleanRole = requestedAdmin ? 'PENDING_ADMIN' : 'STUDENT';

        const existing = await db.get(`SELECT id FROM users WHERE LOWER(email) = ? OR student_id = ?`, [cleanEmail, cleanId]);
        if (existing) {
            return res.status(409).json({ error: "An account with this email or student ID already exists." });
        }

        const result = await db.run(
            `INSERT INTO users (student_id, full_name, email, phone, role) VALUES (?, ?, ?, ?, ?)`,
            [cleanId, full_name.trim(), cleanEmail, cleanPhone, cleanRole]
        );
        const created = await db.get(`SELECT id, student_id, full_name, email, phone, role FROM users WHERE id = ?`, [result.lastID]);

        if (requestedAdmin) {
            const adminEmail = process.env.ADMIN_EMAIL || 'ramoako300@gmail.com';
            const adminPhones = [...new Set([process.env.ADMIN_PHONE || '+233551430412', process.env.ADMIN_PHONE_ALT].filter(Boolean))];
            Promise.allSettled([
                emailService.sendEmail({
                    to: adminEmail,
                    subject: `[HostelEase Admin Alert] New Admin Access Request (${created.full_name})`,
                    text: `Hello Admin,\n\n${created.full_name} (${created.email}, ${created.phone}) has registered and requested Admin access.\n\nPlease sign into the HostelEase Admin Page to approve or reject this request.`
                }),
                ...adminPhones.map(p => smsService.sendSMS(
                    p,
                    `HostelEase ADMIN: ${created.full_name} (${created.email}) requested Admin access. Open Admin Page to approve.`
                ))
            ]).catch(err => console.error('Admin request alert error:', err.message));
        }

        res.status(201).json({
            ...created,
            pendingApproval: requestedAdmin,
            message: requestedAdmin
                ? "Your Admin access request has been submitted and is awaiting Lead Admin approval."
                : "Account created successfully."
        });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Approve a pending Admin access request (Authorized Admin only)
app.post('/api/users/:id/approve-admin', async (req, res) => {
    try {
        const { requesterId } = req.body || {};
        const requester = requesterId
            ? await db.get(`SELECT id, student_id, role FROM users WHERE id = ?`, [requesterId])
            : null;
        if (!isAuthorizedAdmin(requester)) {
            return res.status(403).json({ error: "Forbidden: Only an authorized Admin can approve admin requests." });
        }

        const target = await db.get(`SELECT id, student_id, full_name, email, phone, role FROM users WHERE id = ?`, [req.params.id]);
        if (!target) {
            return res.status(404).json({ error: "User not found." });
        }

        await db.run(`UPDATE users SET role = 'ADMIN' WHERE id = ?`, [target.id]);
        const updated = await db.get(`SELECT id, student_id, full_name, email, phone, role FROM users WHERE id = ?`, [target.id]);

        Promise.allSettled([
            emailService.sendEmail({
                to: updated.email,
                subject: `[HostelEase] Your Admin Access Has Been Approved`,
                text: `Hello ${updated.full_name},\n\nYour HostelEase Admin account request has been approved! You can now sign in and open the Admin Page.`
            }),
            smsService.sendSMS(
                updated.phone,
                `HostelEase: Hello ${updated.full_name}, your Admin access request has been APPROVED.`
            )
        ]).catch(err => console.error('Admin approval notify error:', err.message));

        res.json({ ok: true, user: updated });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Reject a pending Admin access request -> converts account to Student (Authorized Admin only)
app.post('/api/users/:id/reject-admin', async (req, res) => {
    try {
        const { requesterId } = req.body || {};
        const requester = requesterId
            ? await db.get(`SELECT id, student_id, role FROM users WHERE id = ?`, [requesterId])
            : null;
        if (!isAuthorizedAdmin(requester)) {
            return res.status(403).json({ error: "Forbidden: Only an authorized Admin can reject admin requests." });
        }

        const target = await db.get(`SELECT id, student_id, full_name, email, phone, role FROM users WHERE id = ?`, [req.params.id]);
        if (!target) {
            return res.status(404).json({ error: "User not found." });
        }

        await db.run(`UPDATE users SET role = 'STUDENT' WHERE id = ?`, [target.id]);
        const updated = await db.get(`SELECT id, student_id, full_name, email, phone, role FROM users WHERE id = ?`, [target.id]);
        res.json({ ok: true, user: updated });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// List all rooms (Read) - auto-releases expired 15-minute locks
app.get('/api/rooms', async (req, res) => {
    try {
        const now = new Date().toISOString();
        await db.run(
            `UPDATE rooms SET status = 'AVAILABLE', lock_expires_at = NULL 
             WHERE status = 'LOCKED' AND lock_expires_at IS NOT NULL AND lock_expires_at < ?`,
            [now]
        );
        await db.run(
            `UPDATE bookings SET status = 'EXPIRED' 
             WHERE status = 'PENDING' AND room_id IN (
                 SELECT id FROM rooms WHERE status = 'AVAILABLE'
             )`
        );

        const rooms = await db.all(`
            SELECT r.*, h.name as hostel_name, h.gender_type, h.campus_location
            FROM rooms r
            JOIN hostels h ON r.hostel_id = h.id
            ORDER BY r.id DESC
        `);
        res.json(rooms);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Add a new room (Create)
app.post('/api/rooms', async (req, res) => {
    try {
        const { hostel_id, room_number, capacity, price_per_semester, status } = req.body;
        if (!hostel_id || !room_number || !price_per_semester) {
            return res.status(400).json({ error: "Hostel, room number, and price are required." });
        }
        const numericPrice = parseFloat(price_per_semester);
        if (isNaN(numericPrice) || numericPrice <= 0) {
            return res.status(400).json({ error: "Price must be a valid positive number." });
        }
        const numericCapacity = parseInt(capacity) || 1;
        if (numericCapacity <= 0) {
            return res.status(400).json({ error: "Capacity must be at least 1." });
        }
        const validStatuses = ['AVAILABLE', 'LOCKED', 'OCCUPIED'];
        const cleanStatus = validStatuses.includes(status) ? status : 'AVAILABLE';

        const result = await db.run(
            `INSERT INTO rooms (hostel_id, room_number, capacity, price_per_semester, status) VALUES (?, ?, ?, ?, ?)`,
            [hostel_id, room_number.trim(), numericCapacity, numericPrice, cleanStatus]
        );
        res.status(201).json({ id: result.lastID, message: "Room created successfully." });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Edit an existing room (Update)
app.put('/api/rooms/:id', async (req, res) => {
    try {
        const { id } = req.params;
        const { hostel_id, room_number, capacity, price_per_semester, status } = req.body;
        if (!hostel_id || !room_number || !price_per_semester) {
            return res.status(400).json({ error: "Hostel, room number, and price are required." });
        }
        const numericPrice = parseFloat(price_per_semester);
        if (isNaN(numericPrice) || numericPrice <= 0) {
            return res.status(400).json({ error: "Price must be a valid positive number." });
        }
        const numericCapacity = parseInt(capacity) || 1;
        const validStatuses = ['AVAILABLE', 'LOCKED', 'OCCUPIED'];
        const cleanStatus = validStatuses.includes(status) ? status : 'AVAILABLE';

        const result = await db.run(
            `UPDATE rooms SET hostel_id = ?, room_number = ?, capacity = ?, price_per_semester = ?, status = ? WHERE id = ?`,
            [hostel_id, room_number.trim(), numericCapacity, numericPrice, cleanStatus, id]
        );
        if (result.changes === 0) {
            return res.status(404).json({ error: "Room not found." });
        }
        res.json({ message: "Room updated successfully." });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Delete a room (Delete)
app.delete('/api/rooms/:id', async (req, res) => {
    try {
        const { id } = req.params;
        await db.run(`DELETE FROM payments WHERE booking_id IN (SELECT id FROM bookings WHERE room_id = ?)`, [id]);
        await db.run(`DELETE FROM bookings WHERE room_id = ?`, [id]);
        const result = await db.run(`DELETE FROM rooms WHERE id = ?`, [id]);
        if (result.changes === 0) {
            return res.status(404).json({ error: "Room not found." });
        }
        res.json({ message: "Room deleted successfully." });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Reserve bed space (15-min lock)
app.post('/api/bookings/reserve', async (req, res) => {
    try {
        const { userId, roomId } = req.body;
        let targetUserId = userId;
        if (!targetUserId) {
            const firstUser = await db.get("SELECT id FROM users LIMIT 1");
            targetUserId = firstUser ? firstUser.id : 1;
        }
        const result = await bookingService.reserveBedSpace(targetUserId, roomId);
        res.json(result);
    } catch (err) {
        res.status(409).json({ error: err.message });
    }
});

// Paystack configuration metadata for frontend checkout
app.get('/api/payments/config', (req, res) => {
    res.json({
        publicKey: paymentGateway.getPublicKey(),
        mode: paymentGateway.isLiveConfigured() ? 'PAYSTACK_API' : 'PAYSTACK_SANDBOX',
        currency: 'GHS'
    });
});

// Paystack payment completion & verification endpoint
app.post('/api/bookings/pay-sandbox', async (req, res) => {
    try {
        const { reference, channel } = req.body;
        if (!reference) {
            return res.status(400).json({ error: "Booking reference is required." });
        }
        const allowedChannels = ['MOBILE_MONEY', 'CARD'];
        const cleanChannel = allowedChannels.includes(channel) ? channel : 'MOBILE_MONEY';
        const result = await bookingService.confirmPayment(reference, cleanChannel);
        if (result.status !== 'CONFIRMED') {
            return res.status(400).json(result);
        }
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Paystack verification alias
app.post('/api/payments/verify', async (req, res) => {
    try {
        const { reference, channel } = req.body;
        if (!reference) {
            return res.status(400).json({ error: "Transaction reference is required." });
        }
        const allowedChannels = ['MOBILE_MONEY', 'CARD'];
        const cleanChannel = allowedChannels.includes(channel) ? channel : 'MOBILE_MONEY';
        const result = await bookingService.confirmPayment(reference, cleanChannel);
        if (result.status !== 'CONFIRMED') {
            return res.status(400).json(result);
        }
        res.json(result);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// List verified Paystack payment receipts (all for Admin, or filtered by userId for Student)
app.get('/api/payments', async (req, res) => {
    try {
        const payments = await db.all(`
            SELECT p.*, b.user_id, b.room_id, u.full_name, u.student_id, r.room_number, h.name as hostel_name
            FROM payments p
            JOIN bookings b ON p.booking_id = b.id
            JOIN users u ON b.user_id = u.id
            JOIN rooms r ON b.room_id = r.id
            JOIN hostels h ON r.hostel_id = h.id
            ORDER BY p.paid_at DESC
        `);
        res.json(payments);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Student-specific bookings & payment history
app.get('/api/bookings/my/:userId', async (req, res) => {
    try {
        const rows = await db.all(`
            SELECT b.*, r.room_number, r.price_per_semester, h.name as hostel_name, h.campus_location
            FROM bookings b
            JOIN rooms r ON b.room_id = r.id
            JOIN hostels h ON r.hostel_id = h.id
            WHERE b.user_id = ?
            ORDER BY b.created_at DESC
        `, [req.params.userId]);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/payments/my/:userId', async (req, res) => {
    try {
        const rows = await db.all(`
            SELECT p.*, b.room_id, r.room_number, h.name as hostel_name
            FROM payments p
            JOIN bookings b ON p.booking_id = b.id
            JOIN rooms r ON b.room_id = r.id
            JOIN hostels h ON r.hostel_id = h.id
            WHERE b.user_id = ?
            ORDER BY p.paid_at DESC
        `, [req.params.userId]);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Student Hostel Inspection & Porter Appointment Booking
app.get('/api/appointments/my/:userId', async (req, res) => {
    try {
        const rows = await db.all(`
            SELECT a.*, h.name as hostel_name, h.campus_location
            FROM appointments a
            JOIN hostels h ON a.hostel_id = h.id
            WHERE a.user_id = ?
            ORDER BY a.created_at DESC
        `, [req.params.userId]);
        res.json(rows);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.post('/api/appointments', async (req, res) => {
    try {
        const { userId, hostelId, appointmentDate, timeSlot, purpose } = req.body;
        if (!userId || !hostelId || !appointmentDate || !timeSlot || !purpose) {
            return res.status(400).json({ error: "Hostel, date, time slot, and purpose are required." });
        }

        const result = await db.run(
            `INSERT INTO appointments (user_id, hostel_id, appointment_date, time_slot, purpose, status) VALUES (?, ?, ?, ?, ?, 'SCHEDULED')`,
            [userId, hostelId, appointmentDate, timeSlot, purpose.trim()]
        );

        const created = await db.get(`
            SELECT a.*, h.name as hostel_name, h.campus_location
            FROM appointments a
            JOIN hostels h ON a.hostel_id = h.id
            WHERE a.id = ?
        `, [result.lastID]);

        const student = await db.get(`SELECT full_name, email, phone FROM users WHERE id = ?`, [userId]);
        const adminEmail = process.env.ADMIN_EMAIL || 'ramoako300@gmail.com';
        const adminPhones = [...new Set([process.env.ADMIN_PHONE || '+233551430412', process.env.ADMIN_PHONE_ALT].filter(Boolean))];

        emailService.sendEmail({
            to: adminEmail,
            subject: `[HostelEase Admin Alert] New Appointment Scheduled (${created.hostel_name})`,
            text: `New hostel appointment booked:\nStudent: ${student ? student.full_name : 'Student'} (${student ? student.email : ''})\nHostel: ${created.hostel_name}\nDate: ${appointmentDate} at ${timeSlot}\nPurpose: ${purpose}`
        }).catch(() => {});

        for (const p of adminPhones) {
            smsService.sendSMS(
                p,
                `HostelEase ADMIN: Appointment booked by ${student ? student.full_name : 'Student'} for ${created.hostel_name} on ${appointmentDate} (${timeSlot}) - ${purpose}.`
            ).catch(() => {});
        }

        res.status(201).json(created);
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

// Notification gateway status & Admin alert test
app.get('/api/notifications/status', (req, res) => {
    res.json({
        adminEmail: process.env.ADMIN_EMAIL || 'ramoako300@gmail.com',
        adminPhones: [process.env.ADMIN_PHONE || '+233551430412', process.env.ADMIN_PHONE_ALT].filter(Boolean),
        emailMode: emailService.isResendConfigured() ? 'RESEND_LIVE' : (emailService.isSmtpConfigured() ? 'SMTP_LIVE' : 'EMAIL_SANDBOX'),
        smsMode: smsService.isArkeselConfigured() ? 'ARKESEL_LIVE' : (smsService.isTwilioConfigured() ? 'TWILIO_LIVE' : 'SMS_SANDBOX')
    });
});

app.post('/api/notifications/test', async (req, res) => {
    try {
        const adminEmail = (req.body && req.body.email) || process.env.ADMIN_EMAIL || 'ramoako300@gmail.com';
        const adminPhones = (req.body && req.body.phone)
            ? [req.body.phone]
            : [...new Set([process.env.ADMIN_PHONE || '+233551430412', process.env.ADMIN_PHONE_ALT].filter(Boolean))];
        const emailResult = await emailService.sendEmail({
            to: adminEmail,
            subject: '[HostelEase Admin Alert] Live Notification Test',
            text: `Hello Admin,\n\nYour HostelEase email alert channel is active (${new Date().toISOString()}).`
        });
        const smsResults = [];
        for (const phone of adminPhones) {
            smsResults.push(await smsService.sendSMS(
                phone,
                `HostelEase ADMIN TEST: Your SMS alert channel is active (${new Date().toISOString()}).`
            ));
        }
        res.json({ ok: true, emailResult, smsResults });
    } catch (err) {
        res.status(500).json({ error: err.message });
    }
});

app.get('/api/notifications/logs', (req, res) => {
    const combined = [...emailService.getLogs(), ...smsService.getLogs()]
        .sort((a, b) => new Date(b.timestamp) - new Date(a.timestamp))
        .slice(0, 30);
    res.json(combined);
});

// System Health Check & Team Roster
app.get('/api/health', async (req, res) => {
    try {
        const dbHealthy = await db.healthCheck();
        res.json({
            status: 'HEALTHY',
            uptime: process.uptime(),
            timestamp: new Date().toISOString(),
            database: dbHealthy ? 'CONNECTED' : 'DISCONNECTED',
            project: 'HostelEase',
            group: 'Group 2',
            members: [
                { id: '5240101411', name: 'Osei Sarfo Raphael', branch: 'feature/database-seeding-raphael' },
                { id: '5240101412', name: 'Adjei Douglas', branch: 'feature/srs-qa-testing-douglas' },
                { id: '5240101413', name: 'Richard Amoako Korang', branch: 'main (Project Lead & Integrator)' },
                { id: '5240101414', name: 'Ibrahim Mohammed', branch: 'feature/architecture-uml-ibrahim' },
                { id: '5240101415', name: 'Sandra Otu', branch: 'feature/frontend-ui-sandra' },
                { id: '5240101416', name: 'Stephen Diab Junior', branch: 'feature/hostel-crud-stephen' }
            ]
        });
    } catch (err) {
        res.status(500).json({ status: 'UNHEALTHY', error: err.message });
    }
});

const PORT = process.env.PORT || 3000;
db.ready.then(() => {
    const server = app.listen(PORT, '0.0.0.0', () => {
        console.log(`HostelEase server running at http://localhost:${PORT}`);
    });

    server.on('error', (err) => {
        if (err.code === 'EADDRINUSE') {
            console.warn(`HostelEase: Port ${PORT} is already in use by an active server instance.`);
        } else {
            console.error("Server runtime error:", err);
        }
    });
}).catch((err) => {
    console.error("Failed to initialize database before server start:", err);
    process.exit(1);
});
