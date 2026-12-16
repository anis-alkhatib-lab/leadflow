"""Allow retaining cancelled notifications.

Revision ID: 0002
Revises: 0001
"""

from alembic import op

revision = "0002"
down_revision = "0001"
branch_labels = None
depends_on = None


def upgrade():
    op.drop_constraint("notification_status", "notifications", type_="check")
    op.create_check_constraint(
        "notification_status", "notifications", "status IN ('pending','sent','failed','cancelled')"
    )


def downgrade():
    op.execute("UPDATE notifications SET status = 'failed' WHERE status = 'cancelled'")
    op.drop_constraint("notification_status", "notifications", type_="check")
    op.create_check_constraint(
        "notification_status", "notifications", "status IN ('pending','sent','failed')"
    )
