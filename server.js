require('dotenv').config();
const express = require('express');
const cors = require('cors');
const crypto = require('crypto');
const { Pool } = require('pg');
const Razorpay = require('razorpay');

const app = express();
app.use(cors());
app.use(express.json());

const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const razorpay = new Razorpay({
  key_id: process.env.RAZORPAY_KEY_ID,
  key_secret: process.env.RAZORPAY_KEY_SECRET
});

const FEE_RATE = Number(process.env.PLATFORM_FEE_PERCENT || 10) / 100;

// 1. Health Check
app.get('/api/health', (_, res) => res.json({ status: 'ok', service: 'RydeLoop India API' }));

// 2. Browse Vehicles by City & Mode
app.get('/api/vehicles', async (req, res) => {
  try {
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

// 3. Create Order with Automatic 10% Convenience Fee & 90% Razorpay Route Split
app.post('/api/orders/checkout', async (req, res) => {
  try {
    const { serviceMode, rentalPlan, durationQty, customerId, partnerId, vehicleId, baseAmountInr, depositInr = 0, paymentMethod, partnerAccountId } = req.body;
    const convenienceFee = Math.round(baseAmountInr * FEE_RATE);
    const partnerPayout = baseAmountInr - convenienceFee;
    const totalPayablePaise = Math.round((baseAmountInr + convenienceFee + depositInr) * 100);
    const otp = String(Math.floor(1000 + Math.random() * 9000));

    const rzpOrderPayload = {
      amount: totalPayablePaise,
      currency: 'INR',
      receipt: `rydeloop_${Date.now()}`,
      transfers: partnerAccountId ? [{
        account: partnerAccountId,
        amount: Math.round(partnerPayout * 100),
        currency: 'INR',
        notes: { serviceMode, fee_percent: '10%' },
        on_hold: true // Release after OTP handover / trip completion
      }] : []
    };

    const rzpOrder = await razorpay.orders.create(rzpOrderPayload);
    const { rows } = await pool.query(
      `INSERT INTO orders (service_mode, rental_plan, duration_qty, customer_id, partner_id, vehicle_id, base_amount_inr, convenience_fee_inr, partner_payout_inr, deposit_inr, payment_method, razorpay_order_id, handover_otp)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [serviceMode, rentalPlan, durationQty, customerId, partnerId, vehicleId, baseAmountInr, convenienceFee, partnerPayout, depositInr, paymentMethod, rzpOrder.id, otp]
    );

    res.json({ order: rows[0], razorpayOrder: rzpOrder });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
});

// 4. Razorpay Payment Verification Webhook
app.post('/api/webhooks/razorpay', (req, res) => {
  const sig = req.headers['x-razorpay-signature'];
  const expected = crypto.createHmac('sha256', process.env.RAZORPAY_WEBHOOK_SECRET)
    .update(JSON.stringify(req.body)).digest('hex');
  if (sig !== expected) return res.status(400).send('Invalid signature');
  // Update order status to CONFIRMED in PostgreSQL here
  res.json({ received: true });
});

// 5. SOS Emergency Endpoint
app.post('/api/sos', async (req, res) => {
  const { userId, orderId, latitude, longitude } = req.body;
  const { rows } = await pool.query(
    'INSERT INTO sos_alerts (user_id, order_id, latitude, longitude) VALUES ($1,$2,$3,$4) RETURNING *',
    [userId, orderId, latitude, longitude]
  );
  res.json({ alert: rows[0], message: '24x7 Safety Desk alerted' });
});

app.listen(process.env.PORT || 4000, () => console.log('RydeLoop API running'));