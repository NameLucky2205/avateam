---
slug: tickets
title: Tickets, Queue & SLA
category: Communications
order: 60
icon: life-buoy
changelog: Tickets
screens: type:ticket, channels
summary: Receiving customer requests from email, Telegram, MAX, and WhatsApp, working the shared support queue, tracking SLA targets, and replying to customers.
keywords: tickets, support, helpdesk, sla, queue, overdue, channels, telegram, whatsapp, max, bot, canned replies, quick replies
related: mail, knowledge, crm, settings
---

:::demo tickets

## Where Tickets Come From

Customer messages automatically arrive in **Tickets** from every connected channel:
- support mailboxes;
- messengers and bots (**Telegram**, **MAX**, **WhatsApp**) — configured under **Channels**.

AVATEAM automatically identifies the Contact and Company by email address or phone number and links the ticket to the customer profile.

## Handling a Ticket from the Queue

1. Open **Tickets** and select the **New / Unassigned** queue.
2. Open a ticket and click **Take in Work** — this logs your first-response time and assigns the ticket to you.
3. Reply directly from the ticket card: your response is delivered back through the exact channel the customer used (email or messenger).
4. To discuss an issue with colleagues, switch the composer to **Internal Note** (highlighted in amber) — customers never see internal notes.
5. Open the **Knowledge Base** side panel inside the ticket card to find a standard answer and insert the reply or link in seconds.

## SLA Tracking

- Every ticket automatically calculates two targets: **First Response** (time until "Take in Work") and **Resolution** based on the customer's tier (**Priority** — active contract, **Standard** — company without a contract, **Basic** — no company linked).
- Approaching SLA breaches are highlighted in the list and trigger alerts for the assigned agent.
- Business hours, holidays, and SLA thresholds are configured by administrators under **Settings → Support & SLA**.

> [!IMPORTANT]
> Always double-check that the **Internal Note** tab is selected before posting an internal comment for teammates so sensitive notes are never sent to the customer.
