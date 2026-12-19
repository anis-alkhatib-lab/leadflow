"""Detect reuse of an n8n event ID for a different inquiry."""

import sqlalchemy as sa
from alembic import op

revision = "0004"
down_revision = "0003"
branch_labels = None
depends_on = None


def upgrade():
    op.add_column("source_events", sa.Column("request_fingerprint", sa.String(64)))


def downgrade():
    op.drop_column("source_events", "request_fingerprint")
