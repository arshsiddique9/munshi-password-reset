const express = require('express');
const crypto = require('crypto');
const sqlite3 = require('sqlite3').verbose();
const admin = require('firebase-admin');
require('dotenv').config();

const app = express();

// ------ CORS (important for Flutter web/mobile) ------
app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept');
    if (req.method === 'OPTIONS') {
        return res.sendStatus(200);
    }
    next();
});

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// ------ Firebase Admin SDK Initialization (with better error logging) ------
let serviceAccount;
if (process.env.FIREBASE_SERVICE_ACCOUNT) {
    try {
        serviceAccount = JSON.parse(process.env.FIREBASE_SERVICE_ACCOUNT);
        console.log('✅ Firebase initialized using environment variable');
    } catch (e) {
        console.error('❌ Failed to parse FIREBASE_SERVICE_ACCOUNT:', e.message);
        process.exit(1);
    }
} else {
    try {
        serviceAccount = require('./firebase-admin-sdk.json');
        console.log('✅ Firebase initialized using local file');
    } catch (e) {
        console.error('❌ No Firebase credentials found. Set FIREBASE_SERVICE_ACCOUNT env var or place firebase-admin-sdk.json');
        process.exit(1);
    }
}

admin.initializeApp({
    credential: admin.credential.cert(serviceAccount),
});

// ------ SQLite Database Setup ------
const db = new sqlite3.Database('./tokens.db');
db.run(`
    CREATE TABLE IF NOT EXISTS reset_tokens (
        token TEXT PRIMARY KEY,
        email TEXT NOT NULL,
        expires_at INTEGER NOT NULL
    )
`);

// Clean up expired tokens every hour
setInterval(() => {
    db.run(`DELETE FROM reset_tokens WHERE expires_at < ?`, [Date.now()]);
}, 60 * 60 * 1000);

// ------ Helper: Send email via Brevo using direct fetch ------
async function sendResetEmail(toEmail, resetLink) {
    const htmlContent = `
        <div style="background-color:#0B0F19; padding:40px;">
            <div style="max-width:500px; margin:auto; background:#151D30; border-radius:24px; padding:40px;">
                <h1 style="color:#CCFF00;">MUNSHI</h1>
                <p style="color:#AEB7C6;">Hello,</p>
                <p style="color:#AEB7C6;">Click the button below to reset your password. This link will expire in 1 hour.</p>
                <div style="text-align:center; margin:30px 0;">
                    <a href="${resetLink}" style="display:inline-block; background:#CCFF00; color:#0B0F19; text-decoration:none; font-weight:800; padding:12px 28px; border-radius:8px;">Reset Password</a>
                </div>
                <p style="color:#64748B; font-size:12px;">If you did not request this, please ignore this email.</p>
                <hr style="border-color:#24324F;">
                <p style="color:#CCFF00;">The Munshi Team</p>
            </div>
        </div>
    `;

    const brevoPayload = {
        sender: { name: process.env.BREVO_SENDER_NAME || 'Munshi', email: process.env.BREVO_SENDER_EMAIL },
        to: [{ email: toEmail }],
        subject: 'Reset Your Munshi Password',
        htmlContent: htmlContent,
    };

    const response = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            'api-key': process.env.BREVO_API_KEY,
        },
        body: JSON.stringify(brevoPayload),
    });

    if (!response.ok) {
        const errText = await response.text();
        throw new Error(`Brevo API error: ${response.status} ${errText}`);
    }
    return response.json();
}

// ------ Root route (for testing connectivity) ------
app.get('/', (req, res) => {
    res.send('Password Reset Server is running ✅');
});

// ------ API Endpoint: Forgot Password ------
app.post('/api/forgot-password', async (req, res) => {
    const { email } = req.body;
    if (!email) return res.status(400).json({ error: 'Email required' });

    try {
        const user = await admin.auth().getUserByEmail(email).catch((err) => {
            console.log(`User not found: ${email}`);
            return null;
        });
        if (!user) return res.status(404).json({ error: 'No account found with this email.' });

        const token = crypto.randomBytes(32).toString('hex');
        const expiresAt = Date.now() + 60 * 60 * 1000; // 1 hour
        db.run(`INSERT OR REPLACE INTO reset_tokens (token, email, expires_at) VALUES (?, ?, ?)`, [token, email, expiresAt]);

        const baseUrl = process.env.BASE_URL || `https://munshi-password-reset.onrender.com`;
        const resetLink = `${baseUrl}/reset?token=${token}`;
        await sendResetEmail(email, resetLink);
        res.json({ success: true, message: 'Reset link sent to your email.' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Internal server error' });
    }
});

// ------ Serve Password Reset Page ------
app.get('/reset', (req, res) => {
    const { token } = req.query;
    if (!token) return res.status(400).send('Missing token');

    db.get(`SELECT email FROM reset_tokens WHERE token = ? AND expires_at > ?`, [token, Date.now()], (err, row) => {
        if (err || !row) {
            return res.send(`
                <!DOCTYPE html>
                <html>
                <head><meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Link Expired</title>
                <style>body{background:#0B0F19;color:white;font-family: Arial;text-align:center;padding:50px;}</style>
                </head>
                <body><h1>MUNSHI</h1><p>This link is invalid or has expired. Please request a new reset link.</p></body>
                </html>
            `);
        }

        res.send(`
            <!DOCTYPE html>
            <html>
            <head>
                <meta name="viewport" content="width=device-width, initial-scale=1.0">
                <title>Reset Munshi Password</title>
                <style>
                    body { background-color: #0B0F19; font-family: 'Segoe UI', Tahoma, Geneva, Verdana, sans-serif; display: flex; justify-content: center; align-items: center; height: 100vh; margin: 0; padding: 20px; }
                    .container { background-color: #151D30; border-radius: 24px; padding: 40px; max-width: 400px; width: 100%; border: 2px solid #24324F; }
                    h1 { color: #CCFF00; text-align: center; margin-bottom: 24px; }
                    input { width: 100%; padding: 14px; margin: 10px 0; background: #0B0F19; border: 1px solid #24324F; border-radius: 12px; color: white; font-size: 16px; box-sizing: border-box; }
                    button { width: 100%; padding: 14px; background: #CCFF00; color: #0B0F19; border: none; border-radius: 12px; font-weight: bold; font-size: 16px; cursor: pointer; margin-top: 10px; }
                    .error { color: #ff4444; text-align: center; margin-top: 10px; }
                    .success { color: #CCFF00; text-align: center; margin-top: 10px; }
                </style>
            </head>
            <body>
            <div class="container">
                <h1>MUNSHI</h1>
                <form id="resetForm">
                    <input type="password" id="password" placeholder="New Password" required minlength="6">
                    <input type="password" id="confirm" placeholder="Confirm Password" required>
                    <button type="submit">Reset Password</button>
                </form>
                <div id="message"></div>
            </div>
            <script>
                document.getElementById('resetForm').addEventListener('submit', async (e) => {
                    e.preventDefault();
                    const password = document.getElementById('password').value;
                    const confirm = document.getElementById('confirm').value;
                    const msgDiv = document.getElementById('message');
                    if (password !== confirm) return msgDiv.innerHTML = '<div class="error">Passwords do not match</div>';
                    if (password.length < 6) return msgDiv.innerHTML = '<div class="error">Password must be at least 6 characters</div>';
                    try {
                        const response = await fetch('/api/reset-password', {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify({ token: '${token}', newPassword: password })
                        });
                        const data = await response.json();
                        if (response.ok) msgDiv.innerHTML = '<div class="success">Password reset successful! You can now login.</div>';
                        else msgDiv.innerHTML = '<div class="error">' + data.error + '</div>';
                    } catch (err) {
                        msgDiv.innerHTML = '<div class="error">Network error. Please try again.</div>';
                    }
                });
            </script>
            </body>
            </html>
        `);
    });
});

// ------ API Endpoint: Reset Password ------
app.post('/api/reset-password', async (req, res) => {
    const { token, newPassword } = req.body;
    if (!token || !newPassword) return res.status(400).json({ error: 'Token and password required' });

    try {
        const row = await new Promise((resolve, reject) => {
            db.get(`SELECT email FROM reset_tokens WHERE token = ? AND expires_at > ?`, [token, Date.now()], (err, row) => {
                if (err) reject(err);
                else resolve(row);
            });
        });
        if (!row) return res.status(400).json({ error: 'Invalid or expired token' });

        const user = await admin.auth().getUserByEmail(row.email);
        await admin.auth().updateUser(user.uid, { password: newPassword });
        db.run(`DELETE FROM reset_tokens WHERE token = ?`, [token]);
        res.json({ success: true, message: 'Password updated successfully' });
    } catch (error) {
        console.error(error);
        res.status(500).json({ error: 'Failed to reset password. Try again later.' });
    }
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, '0.0.0.0', () => console.log(`✅ Password reset server running on port ${PORT}`));
