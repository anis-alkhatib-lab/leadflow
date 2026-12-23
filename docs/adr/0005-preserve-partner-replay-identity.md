# Preserve partner replay identity through Lead schema changes

Keep the existing normalized partner fingerprint projection as a compatibility contract independent of the Lead write model. The projection preserves field order, serialization, defaults and timestamp normalization, including the nullable legacy follow-up field. Continue using the same projection for new partner events so upgrades preserve replay and changed-payload detection without rewriting stored hashes.

Preserve the shared webhook source and external ID identity. Keep direct webhook ID-only replay and the current behavior for old events without a fingerprint. Accept valid legacy scheduling data at the existing input boundaries and apply it only where needed for compatibility. Ordinary Lead writes preserve previously saved follow-up times without scheduling new mail.
