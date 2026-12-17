# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users
One person, Leon, paying off his own credit cards. He uses it mostly as a Home Screen app on his iPhone, and sometimes on a desktop browser. It is not built for other users.

## Product Purpose
A personal credit card payoff tracker. It shows what he owes, plans which card to pay and how much, splits each paycheck into card payments, set-aside cash and spending money, reminds him before due dates, and keeps his devices in sync.

Success means being debt-free sooner while paying the least interest.

## Positioning
It runs on his own bank data (linked through Plaid). It knows which minimums and statement balances are already paid this month and builds the payoff plan (avalanche, snowball or smart) around the real numbers, not estimates.

## Operating Context
- Opened on the iPhone throughout the month: to check what's due, log a payment, or split a paycheck.
- A daily bank sync updates balances, minimums, due dates, statement dates, checking balances and transactions.
- Phone push reminders and reminder emails point back into the app. On the 1st of each month a recap opens the month summary.

## Capabilities and Constraints
- One static `index.html` on GitHub Pages: no build step, no framework. Chart.js 4.4.1 from cdnjs is the only outside script, besides Plaid Link.
- Tabs: Overview, Planner, Rewards, More. Demo mode with sample data at `?demo=1`, the only mode allowed in screenshots.
- Data lives on each device and syncs through Supabase. Cloudflare Workers handle Plaid, push reminders and emails.
- iPhone Safari as a Home Screen app is the main target: safe areas, 44px tap targets, push and Face ID only from the Home Screen.
- Terms he uses: "Set aside", "Safe to spend", "Due soon", "Paid down", "Debt-free by".

## Brand Commitments
- The current look is a friendly finance app in a NerdWallet style that Leon picked: dark navy by default (`#0E1621` background, `#172230` blocks), green accent `#2FD08A`, Inter, rounded 18px blocks, compact and app-like. Fast, short motion (whole entrance about half a second).
- Binding reference named by Leon: the SBB design system (https://digital.sbb.ch/en/design-system/getting-started/intro/), to be followed closely. How it fits with the current NerdWallet look is not decided yet. Changing the look is a redesign and needs his yes first.
- His likes and dislikes, learned over time, are in `TASTE.md`.
- Voice: plain words, sentence case, short sentences. Name things by what they mean to him, not by how they work.

## Evidence on Hand
- Sample cards, payments, bank accounts, transactions and rewards in demo mode (`?demo=1`).
- His real data is private (balances, card names, due dates, account details). It never goes into screenshots, demo data, commits, tests or anything public.

## Product Principles
- Real numbers first: every screen opens on its numbers, and plans use what the bank says is actually owed.
- Compact over complete: short paged lists (5 per page), forms folded behind a tap, no oversized blocks.
- Say what to do next: name the payment, the card and the amount, not just the state.
- Private by default: no secrets in the source, private financial data stays on his devices and his own database.

## Accessibility & Inclusion
Minimums for future work: text contrast at least 4.5:1 in the dark theme, tap targets at least 44px, and reduced motion respected.
