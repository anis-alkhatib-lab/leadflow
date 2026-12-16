# LeadFlow demo script

Start with a [fresh demo seed](../README.md#seed-and-reset). Open the English workspace at `http://127.0.0.1:3000/en` and Mailpit at `http://127.0.0.1:8025`. Keep the [one-row CSV](../frontend/public/demo-duplicate.csv) ready for upload. Keep the demo clock at current time.

| Time | Show | Suggested narration |
| --- | --- | --- |
| 0–10 sec | Open **Overview** and point to lead sources, overdue inquiries and win rate. | “LeadFlow brings inquiries from web forms, spreadsheets and webhooks into one sales workspace.” |
| 10–26 sec | Select **Switch to Arabic**, then **عميل جديد**. Enter **أمل الحربي**, **amal.harbi@example.com** and the inquiry from the [Arabic sample](../frontend/public/webhook-ar.json). Click **إنشاء عميل**. | “A coordinator can work in Arabic. The sales keyword classifies this property inquiry, and the next active agent becomes its owner.” |
| 26–40 sec | Go to **استيراد CSV**, choose the one-row CSV, click **استيراد CSV**, then open the matched lead with **فتح العميل**. | “The same person appears in the export. LeadFlow matches the uppercase email and opens the existing record with its original owner.” |
| 40–53 sec | Search for `amal.harbi@example.com` in Mailpit and show the one assignment message. | “The coordinator kept one prospect record, and the agent received one assignment message in the simulated inbox.” |
| 53–70 sec | In Arabic **Automation**, click **تقديم ٢٤ ساعة**. Return to the same Mailpit search and wait for the second message. | “This lead still needs a response, so the scheduler sends one reminder after 24 hours.” |
| 70–88 sec | Open the [Arabic pipeline](http://127.0.0.1:3000/ar/pipeline). Change the lead's stage from New to **تم التواصل**, then open the lead from that column to show its activity. | “The coordinator marks the lead contacted. LeadFlow saves the new stage and records the transition in the activity history.” |

The recording uses the working local application and synthetic data. See the [GitHub release](https://github.com/anis-alkhatib-lab/leadflow/releases/tag/v1.0.0) for the captioned walkthrough.
