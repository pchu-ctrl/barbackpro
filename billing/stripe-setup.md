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
- 30-day free trial on both plans, card required at sign-up.
- Stripe setting: `trial_period_days = 30`.
- One trial per card, plus one per owner email (see the design notes).

## Settings to turn on
- Customer portal (cancel, change plan, update card).
- Emails: receipts and failed-payment emails.

## Keys
- Publishable key: may go in the website.
- Secret key and webhook signing secret: only on the server (Supabase Edge Function secrets). Never in the app or the landing page.
