# RTM calculator lead gate: deployment notes

Nothing here has been deployed or created in Resend, Netlify or Supabase yet.

## What changed
- `Index.html`: landing page (hero + form, RTM codes, Connect features, RPM note), calculator hidden until the form is submitted, success panel with PDF, Calendly and /connect links. UTM parameters from the Ally ad link are captured.
- `netlify/functions/lead.js`: receives the form, emails the lead to the owner, and adds the person to a Resend contact list for the drip campaign.

## Before it goes live
1. **Host.** The function assumes the site is deployed on Netlify (same pattern as Connect patient email). Deploy the whole Calculator folder, including `netlify/`.
2. **Env vars on the Netlify site:**
   - `RESEND_API_KEY`
   - `LEAD_NOTIFY_TO` = david.zink@activesos.com
   - `LEAD_FROM` = `Active SOS <info@activesos.com>` (activesos.com is verified in Resend)
   - `RESEND_SEGMENT_ID` = id of a new segment, e.g. "RTM Calculator Leads"
   - `APOLLO_API_KEY` (Apollo master API key) and optional `APOLLO_LABEL` (default "RTM Calculator Leads"). Each lead is added to that Apollo list. Apollo's request shape is unverified until a live test.
   - `ALLOWED_ORIGINS` (optional, default is https://calculator.activesos.com)
3. **Resend setup:** create the segment, and create these contact properties (string): `lead_phone`, `lead_source`, `utm_source`, `utm_medium`, `utm_campaign`, `consent_at`.
4. **PDF:** put the overview at `/Active-SOS-Connect-RTM-RPM-Overview.pdf` (or change `href` on `#pdfLink`). The file does not exist yet.
5. **Verify links:** privacy and terms URLs in the consent text (`privacy-policy.html`, `terms-and-conditions.html`) and the logo, if added.
6. **Test:** submit a real lead from a phone using `?utm_source=test&utm_campaign=ally`, confirm the email arrives, the contact appears in the segment with properties, and the calculator unlocks.

## Decisions to confirm
- **SMS.** The consent text covers email, calls and text. Your Twilio A2P campaign was registered for provider alerts and patient check-ins, not marketing. Do not text leads until the campaign covers it, or remove "text message" from the consent line. Email drip is unaffected.
- **Email drip.** Every drip email needs an unsubscribe link and your mailing address (CAN-SPAM). Resend broadcasts and automations handle the link.
- **Gate strength.** The gate is a lead-capture gate, not security. The calculator code is in the page and returning visitors are remembered in the browser.
- **Leads are not stored in the Connect portal database** (`activesos-portal` holds patient data).
