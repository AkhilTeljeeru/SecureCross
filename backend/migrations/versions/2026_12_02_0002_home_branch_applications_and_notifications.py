"""home_branch_applications_and_notifications

Revision ID: 0002_home_branch_apps
Revises: 0001_initial_schema
Create Date: 2026-12-02 00:00:00
"""
from typing import Sequence, Union

from alembic import op
import sqlalchemy as sa

revision: str = "0002_home_branch_apps"
down_revision: Union[str, None] = "0001_initial_schema"
branch_labels: Union[str, Sequence[str], None] = None
depends_on: Union[str, Sequence[str], None] = None


def upgrade() -> None:
    op.create_table(
        "withdrawal_applications",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("application_reference", sa.String(length=64), nullable=False, unique=True),
        sa.Column("customer_id", sa.String(length=64), sa.ForeignKey("customers.id"), nullable=False),
        sa.Column("customer_name", sa.String(length=255), nullable=False),
        sa.Column("customer_reference", sa.String(length=64), nullable=False),
        sa.Column("synthetic_pan", sa.String(length=32), nullable=False),
        sa.Column("home_bank_id", sa.String(length=64), nullable=True),
        sa.Column("home_bank_name", sa.String(length=255), nullable=False),
        sa.Column("home_branch_id", sa.String(length=64), nullable=False),
        sa.Column("home_branch_name", sa.String(length=255), nullable=False),
        sa.Column("home_branch_code", sa.String(length=64), nullable=False),
        sa.Column("visiting_bank_id", sa.String(length=64), nullable=True),
        sa.Column("visiting_bank_name", sa.String(length=255), nullable=False),
        sa.Column("visiting_branch_id", sa.String(length=64), sa.ForeignKey("branches.id"), nullable=False),
        sa.Column("visiting_branch_name", sa.String(length=255), nullable=False),
        sa.Column("visiting_branch_code", sa.String(length=64), nullable=False),
        sa.Column("submitted_by_operator_id", sa.String(length=64), sa.ForeignKey("operators.id"), nullable=False),
        sa.Column("submitted_by_operator_name", sa.String(length=255), nullable=False),
        sa.Column("submitted_by_role", sa.String(length=32), nullable=False),
        sa.Column("verification_session_id", sa.String(length=64), sa.ForeignKey("verification_sessions.id"), nullable=False),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("currency", sa.String(length=16), nullable=False, server_default="INR"),
        sa.Column("biometric_summary", sa.JSON(), nullable=False),
        sa.Column("account_snapshot", sa.JSON(), nullable=False),
        sa.Column("operator_notes", sa.String(length=1024), nullable=True),
        sa.Column("status", sa.String(length=48), nullable=False, server_default="PENDING_HOME_BRANCH_APPROVAL"),
        sa.Column("reviewed_by_operator_id", sa.String(length=64), nullable=True),
        sa.Column("reviewed_by_operator_name", sa.String(length=255), nullable=True),
        sa.Column("reviewed_by_role", sa.String(length=32), nullable=True),
        sa.Column("decision_notes", sa.String(length=1024), nullable=True),
        sa.Column("rejection_reason_code", sa.String(length=64), nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("transaction_id", sa.String(length=64), nullable=True),
        sa.Column("transaction_reference", sa.String(length=64), nullable=True),
        sa.Column("completed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("updated_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.CheckConstraint("amount > 0 AND amount <= 50000", name="chk_wa_amount_limit"),
        sa.CheckConstraint(
            "visiting_branch_id <> home_branch_id", name="chk_wa_visiting_not_home"
        ),
    )
    op.create_index("ix_wa_home_branch_status", "withdrawal_applications", ["home_branch_id", "status"])
    op.create_index("ix_wa_visiting_branch", "withdrawal_applications", ["visiting_branch_id"])

    op.create_table(
        "withdrawal_application_decisions",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column(
            "application_id",
            sa.String(length=64),
            sa.ForeignKey("withdrawal_applications.id", ondelete="CASCADE"),
            nullable=False,
        ),
        sa.Column("previous_status", sa.String(length=48), nullable=False),
        sa.Column("new_status", sa.String(length=48), nullable=False),
        sa.Column("reviewer_id", sa.String(length=64), nullable=False),
        sa.Column("reviewer_name", sa.String(length=255), nullable=False),
        sa.Column("reviewer_role", sa.String(length=32), nullable=False),
        sa.Column("reviewer_branch_id", sa.String(length=64), nullable=False),
        sa.Column("notes", sa.String(length=1024), nullable=True),
        sa.Column("reason_code", sa.String(length=64), nullable=True),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
    )

    op.create_table(
        "branch_notifications",
        sa.Column("id", sa.String(length=64), primary_key=True),
        sa.Column("target_scope", sa.String(length=32), nullable=False),
        sa.Column("target_branch_id", sa.String(length=64), nullable=False),
        sa.Column("target_bank_id", sa.String(length=64), nullable=True),
        sa.Column("event_type", sa.String(length=64), nullable=False),
        sa.Column("title", sa.String(length=255), nullable=False),
        sa.Column("message", sa.String(length=1024), nullable=False),
        sa.Column("application_id", sa.String(length=64), sa.ForeignKey("withdrawal_applications.id"), nullable=False),
        sa.Column("application_reference", sa.String(length=64), nullable=False),
        sa.Column("transaction_id", sa.String(length=64), nullable=True),
        sa.Column("customer_id", sa.String(length=64), nullable=False),
        sa.Column("customer_name", sa.String(length=255), nullable=False),
        sa.Column("amount", sa.Numeric(14, 2), nullable=False),
        sa.Column("visiting_branch_id", sa.String(length=64), nullable=False),
        sa.Column("visiting_branch_name", sa.String(length=255), nullable=False),
        sa.Column("home_branch_id", sa.String(length=64), nullable=False),
        sa.Column("home_branch_name", sa.String(length=255), nullable=False),
        sa.Column("status", sa.String(length=16), nullable=False, server_default="UNREAD"),
        sa.Column("priority", sa.String(length=16), nullable=False, server_default="HIGH"),
        sa.Column("created_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("read_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("read_by_operator_id", sa.String(length=64), nullable=True),
    )
    op.create_index("ix_bn_target_branch_status", "branch_notifications", ["target_branch_id", "status"])

    op.add_column(
        "transactions",
        sa.Column("application_id", sa.String(length=64), nullable=True),
    )
    op.create_foreign_key(
        "fk_transactions_application_id",
        "transactions",
        "withdrawal_applications",
        ["application_id"],
        ["id"],
    )


def downgrade() -> None:
    op.drop_constraint("fk_transactions_application_id", "transactions", type_="foreignkey")
    op.drop_column("transactions", "application_id")
    op.drop_index("ix_bn_target_branch_status", table_name="branch_notifications")
    op.drop_table("branch_notifications")
    op.drop_table("withdrawal_application_decisions")
    op.drop_index("ix_wa_visiting_branch", table_name="withdrawal_applications")
    op.drop_index("ix_wa_home_branch_status", table_name="withdrawal_applications")
    op.drop_table("withdrawal_applications")
