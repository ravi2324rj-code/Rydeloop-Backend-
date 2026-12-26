require('dotenv').config();
const express = require('express');
const cors = require('cors');
const { Pool } = require('pg');

const app = express();
app.use(cors());
app.use(express.json());

const pool = process.env.DATABASE_URL
  ? new Pool({ connectionString: process.env.DATABASE_URL, ssl: { rejectUnauthorized: false } })
  : null;

const FEE_RATE = Number(process.env.PLATFORM_FEE_PERCENT || 10) / 100;
const PHONEPE_ENV = process.env.PHONEPE_ENV || 'SANDBOX'; // SANDBOX or PRODUCTION
const PHONEPE_CLIENT_ID = process.env.PHONEPE_CLIENT_ID || '';
const PHONEPE_CLIENT_SECRET = process.env.PHONEPE_CLIENT_SECRET || '';
const PHONEPE_CLIENT_VERSION = process.env.PHONEPE_CLIENT_VERSION || '1';
const FRONTEND_URL = process.env.FRONTEND_URL || 'https://rydeloop.in';

const PHONEPE_BASE = PHONEPE_ENV === 'PRODUCTION'
  ? 'https://api.phonepe.com/apis/pg'
  : 'https://api-preprod.phonepe.com/apis/pg-sandbox';
const PHONEPE_AUTH_URL = PHONEPE_ENV === 'PRODUCTION'
  ? 'https://api.phonepe.com/apis/identity-manager/v1/oauth/token'
  : 'https://api-preprod.phonepe.com/apis/pg-sandbox/v1/oauth/token';

async function getPhonePeToken() {
  const body = new URLSearchParams({
    client_id: PHONEPE_CLIENT_ID,
    client_secret: PHONEPE_CLIENT_SECRET,
    client_version: PHONEPE_CLIENT_VERSION,
    grant_type: 'client_credentials'
  });
  const res = await fetch(PHONEPE_AUTH_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body
  });
  const data = await res.json();
  if (!res.ok || !data.access_token) {
    throw new Error(data.message || 'Failed to get PhonePe access token');
  }
  return data.access_token;
}

// 1. Health Check
app.get('/api/health', (_, res) => res.json({
  status: 'ok',
  service: 'RydeLoop India API',
  payments: PHONEPE_CLIENT_ID && PHONEPE_CLIENT_SECRET ? `PhonePe (${PHONEPE_ENV})` : 'PhonePe not configured yet',
  database: pool ? 'configured' : 'missing DATABASE_URL'
}));

// 2. Browse Vehicles by City & Mode
app.get('/api/vehicles', async (req, res) => {
  try {
    if (!pool) return res.status(503).json({ error: 'DATABASE_URL not configured' });
    const { city, mode = 'RENT', category } = req.query;
    const params = [mode];
    let sql = `SELECT v.*, u.full_name AS owner_name FROM vehicles v
               JOIN users u ON v.owner_id = u.id
               WHERE v.is_active = TRUE AND v.listing_mode = $1`;
    if (city && city !== 'All') { params.push(city); sql += ` AND v.city = $${params.length}`; }
    if (category && category !== 'All') { params.push(category); sql += ` AND v.category = $${params.length}`; }
    sql += ' ORDER BY v.created_at DESC';
    const { rows } = await pool.query(sql, params);
    res.json(rows);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 3. Create Order & Initiate PhonePe Standard Checkout v2 (10% Fee + 90% Partner Share)
app.post('/api/orders/checkout', async (req, res) => {
  try {
    const {
      serviceMode, rentalPlan, durationQty = 1,
      customerId, partnerId, vehicleId,
      baseAmountInr, depositInr = 0, paymentMethod = 'PhonePe UPI'
    } = req.body;

    const base = Number(baseAmountInr || 0);
    const deposit = Number(depositInr || 0);
    const convenienceFee = Math.round(base * FEE_RATE);
    const partnerPayout = base - convenienceFee;
    const totalPayablePaise = Math.round((base + convenienceFee + deposit) * 100);
    const merchantOrderId = `RL-${Date.now()}`;
    const otp = String(Math.floor(1000 + Math.random() * 9000));

    let orderRecord = {
      merchantOrderId, serviceMode, rentalPlan, durationQty,
      baseAmountInr: base, convenienceFeeInr: convenienceFee,
      partnerPayoutInr: partnerPayout, depositInr: deposit,
      handoverOtp: otp, status: 'PENDING_PAYMENT'
    };

    if (pool) {
      const { rows } = await pool.query(
        `INSERT INTO orders (service_mode, rental_plan, duration_qty, customer_id, partner_id, vehicle_id, base_amount_inr, convenience_fee_inr, partner_payout_inr, deposit_inr, payment_method, razorpay_order_id, handover_otp)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
        [serviceMode, rentalPlan, durationQty, customerId, partnerId, vehicleId, base, convenienceFee, partnerPayout, deposit, paymentMethod, merchantOrderId, otp]
      );
      orderRecord = rows[0];
    }

    if (!PHONEPE_CLIENT_ID || !PHONEPE_CLIENT_SECRET) {
      return res.json({
        order: orderRecord,
        paymentMode: 'DEMO_UPI',
        message: 'Add PHONEPE_CLIENT_ID and PHONEPE_CLIENT_SECRET in Render to redirect to live PhonePe Checkout.'
      });
    }

    const token = await getPhonePeToken();
    const payRes = await fetch(`${PHONEPE_BASE}/checkout/v2/pay`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `O-Bearer ${token}`
      },
      body: JSON.stringify({
        merchantOrderId,
        amount: totalPayablePaise,
        paymentFlow: {
          type: 'PG_CHECKOUT',
          message: `RydeLoop ${serviceMode} booking`,
          merchantUrls: { redirectUrl: `${FRONTEND_URL}/?order=${merchantOrderId}` }
        }
      })
    });
    const payData = await payRes.json();
    if (!payRes.ok) {
      return res.status(400).json({ error: payData.message || 'PhonePe checkout failed', details: payData });
    }

    res.json({ order: orderRecord, phonepe: payData, redirectUrl: payData.redirectUrl });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Verify PhonePe Order Status
app.get('/api/orders/:merchantOrderId/status', async (req, res) => {
  try {
    const { merchantOrderId } = req.params;
    const token = await getPhonePeToken();
    const statusRes = await fetch(`${PHONEPE_BASE}/checkout/v2/order/${encodeURIComponent(merchantOrderId)}/status`, {
      headers: { 'Authorization': `O-Bearer ${token}` }
    });
    const data = await statusRes.json();
    if (pool && data.state === 'COMPLETED') {
      await pool.query(
        'UPDATE orders SET status = $1 WHERE razorpay_order_id = $2',
        ['CONFIRMED', merchantOrderId]
      );
    }
    res.json(data);
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 5. SOS Emergency Endpoint
app.post('/api/sos', async (req, res) => {
  try {
    if (!pool) return res.status(503).json({ error: 'DATABASE_URL not configured' });
    const { userId, orderId, latitude, longitude } = req.body;
    const { rows } = await pool.query(
      'INSERT INTO sos_alerts (user_id, order_id, latitude, longitude) VALUES ($1,$2,$3,$4) RETURNING *',
      [userId, orderId, latitude, longitude]
    );
    res.json({ alert: rows[0], message: '24x7 Safety Desk alerted' });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

app.listen(process.env.PORT || 4000, () => console.log('RydeLoop PhonePe API running'));