-- RydeLoop India Production PostgreSQL Schema
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";

CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  full_name TEXT NOT NULL,
  phone TEXT UNIQUE NOT NULL,
  city TEXT NOT NULL DEFAULT 'Ludhiana',
  kyc_status TEXT NOT NULL DEFAULT 'PENDING', -- PENDING | VERIFIED | REJECTED
  dl_number TEXT,
  aadhaar_last4 TEXT,
  payout_upi TEXT,
  razorpay_account_id TEXT, -- Linked Account ID for 90% Route splits
  mask_phone BOOLEAN DEFAULT TRUE,
  hide_exact_address BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE vehicles (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  owner_id UUID REFERENCES users(id) ON DELETE CASCADE,
  listing_mode TEXT NOT NULL CHECK (listing_mode IN ('RENT', 'SALE')),
  category TEXT NOT NULL CHECK (category IN ('Car', 'Scooter', 'SUV', 'Bike', 'Auto', 'Mini-Van')),
  title TEXT NOT NULL,
  city TEXT NOT NULL,
  locality TEXT NOT NULL,
  latitude NUMERIC(9,6),
  longitude NUMERIC(9,6),
  daily_rate_inr NUMERIC(10,2),
  sale_price_inr NUMERIC(12,2),
  security_deposit_inr NUMERIC(10,2) DEFAULT 0,
  rc_verified BOOLEAN DEFAULT FALSE,
  insurance_verified BOOLEAN DEFAULT FALSE,
  is_active BOOLEAN DEFAULT TRUE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE pilots (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES users(id) ON DELETE CASCADE,
  role TEXT NOT NULL, -- Ride Captain | Parcel Partner | Both
  vehicle_type TEXT NOT NULL,
  reg_number TEXT NOT NULL,
  is_online BOOLEAN DEFAULT FALSE,
  kyc_verified BOOLEAN DEFAULT FALSE,
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE orders (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  service_mode TEXT NOT NULL CHECK (service_mode IN ('RENT', 'RIDE', 'PURCHASE', 'PARCEL')),
  rental_plan TEXT, -- hourly | daily | weekly | monthly | quarterly | halfyearly | yearly
  duration_qty INTEGER DEFAULT 1,
  customer_id UUID REFERENCES users(id),
  partner_id UUID REFERENCES users(id),
  vehicle_id UUID REFERENCES vehicles(id),
  pickup_address TEXT,
  drop_address TEXT,
  base_amount_inr NUMERIC(10,2) NOT NULL,
  convenience_fee_inr NUMERIC(10,2) NOT NULL, -- 10% Platform Fee
  partner_payout_inr NUMERIC(10,2) NOT NULL,  -- 90% Partner Share
  deposit_inr NUMERIC(10,2) DEFAULT 0,
  payment_method TEXT NOT NULL,
  razorpay_order_id TEXT,
  razorpay_payment_id TEXT,
  handover_otp TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING_PAYMENT',
  created_at TIMESTAMPTZ DEFAULT NOW()
);

CREATE TABLE sos_alerts (
  id UUID PRIMARY KEY DEFAULT uuid_generate_v4(),
  user_id UUID REFERENCES users(id),
  order_id UUID REFERENCES orders(id),
  latitude NUMERIC(9,6),
  longitude NUMERIC(9,6),
  status TEXT DEFAULT 'OPEN',
  created_at TIMESTAMPTZ DEFAULT NOW()
);