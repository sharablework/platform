# Example: a small CRM

1. `create_table` Company: Name (text, required), Industry (select: Software, Retail, Manufacturing, Healthcare),
   Website (url), Employees (number, min 0).
2. `create_table` Contact: Full name (text, required), Email, Phone, Company (reference → company).
3. `create_table` Deal: Title (required), Company (reference → company, required), Contacts (reference → contact,
   many), Stage (select Lead, Qualified, Proposal, Won, Lost; role status; default Lead), Amount (currency USD),
   Discount (percent), Net amount (currency, formula
   `amount * (1.0 - (discount == null ? 0.0 : discount) / 100.0)`), Close date (date), Days to close (number,
   formula `daysBetween(today(), close_date)`), Loss reason (long text), Owner (reference → @member, role owner).
4. `upsert_record_type` deal: validation `!((stage == "Lost") && (isEmpty(loss_reason)))` with
   message "Say why the deal was lost." on `loss_reason`; `visibleWhen: "stage == 'Lost'"` on loss_reason; owner
   default `{kind: "context", ref: "currentUser"}`; `ai.expose: true` with guidance.
5. `create_app` slug `crm`, data types company, contact, deal.
6. `add_sample_rows` for companies, then contacts and deals using the company ids.
7. `validate_app`, `preview_url`; publish when asked.
