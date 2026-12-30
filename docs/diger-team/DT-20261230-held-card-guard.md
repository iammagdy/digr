# DT-20261230-held-card-guard

A saved card that cannot run is refused before any points are held. No price is shown and approve does not start.

## What changes for the customer

- The card's main tool is held or blocked, or a required input is missing: no price, no approve, the line below, and nothing is held.
- Every contact-search tool on a contact step is gone: the same.
- One alternate is held, or one of several contact tools is held: the card stays approvable at the same price. The run skips the held tool.
- A mission already running, whose main tool is held and which has a permitted alternate: the alternate delivers, and the customer pays only for what was delivered.
- Every other card is unchanged.

The line the customer reads, the final wording (COPY-FINAL ad9ba034, the only difference from reference.patch cefc23b5):

الخدمة التي تحتاجها هذه الخطة غير متاحة الآن، ولم يُحجز شيء من رصيدك. أعد إرسال الطلب لنجهّز لك خطة جديدة، وقد نستخدم فيها خدمة أخرى.

## Release condition

Before the merge, `planCannotRun` is run read-only on every open production card. Any card it refuses is listed first, with the stage, the cause (held tool, missing input, or contact step), and whether that stage has pinned rows.

## Rollback

Revert this pull request and redeploy the web and the agent. Nothing stored is changed, so nothing has to be repaired.
