"""Cancel unsent custom follow-up emails while preserving delivery history."""

from alembic import op

revision = "0005"
down_revision = "0004"
branch_labels = None
depends_on = None


def upgrade():
    op.execute(
        """
        UPDATE notifications
        SET status = 'cancelled'
        WHERE kind = 'follow_up' AND status IN ('pending', 'failed')
        """
    )


def downgrade():
    # The original status cannot be reconstructed. Restore the coordinated backup
    # before running an earlier scheduler.
    pass
