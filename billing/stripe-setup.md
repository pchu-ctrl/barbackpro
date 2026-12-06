# Stripe setup (Bar Back Pro)

Create these in Stripe (Product catalogue). USD. Use Stripe Tax if you want sales tax calculated automatically (check with an accountant).

## Products and prices

### 1. Bar Back Pro — Starter
- Description: Up to two areas, unlimited team members.
- Price A: $10.00 / month, recurring, monthly
- Price B: $100.00 / year, recurring, yearly
- Metadata: `plan=starter`, `max_areas=2`

### 2. Bar Back Pro — Unlimited
- Description: Unlimited areas and team members.
- Price C: $25.00 / month, recurring, monthly
- Price D: $250.00 / year, recurring, yearly
- Metadata: `plan=unlimited`, `max_areas=unlimited`

Deliveries and Sales are business-wide, so they don't count as areas.

## Trial
- 30-day free trial, no card at sign-up. The trial starts when the business is created (in the database).
- If an owner chooses a plan during the trial, Checkout carries the remaining trial days over, so the first charge is when the trial ends.
- Not built yet: one trial per card. Stripe only sees the card at Checkout, so this would need a check there.
- Known gap: an owner can start a new trial with a new email. That creates a new, empty business; the old data stays under the old email.

## Settings to turn on
- Customer portal (cancel, change plan, update card).
- Emails: receipts and failed-payment emails.

## Functions (Supabase Edge Functions, code in `Beer Count/supabase/functions/`)
- `create-checkout`: owner chooses a plan; returns a Stripe Checkout link.
- `customer-portal`: owner manages billing (change plan, cancel, card).
- `stripe-webhook`: Stripe sends subscription changes here; updates the business's subscription row.
- Stripe webhook endpoint: `https://xapesknbkuygjreldojp.functions.supabase.co/stripe-webhook`. Events: `customer.subscription.created`, `customer.subscription.updated`, `customer.subscription.deleted`.
- Secrets to set in Supabase: `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`, `PRICE_STARTER_MONTH`, `PRICE_STARTER_YEAR`, `PRICE_UNLIMITED_MONTH`, `PRICE_UNLIMITED_YEAR` (the four price IDs, `price_...`).

## Keys
- Publishable key: may go in the website.
- Secret key and webhook signing secret: only on the server (Supabase Edge Function secrets). Never in the app or the landing page.
