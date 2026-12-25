import uuid
from datetime import datetime
from sqlalchemy import (
    Column, String, Text, Float, Integer, Boolean, DateTime, ForeignKey, Table, LargeBinary, Enum as SAEnum
)
from sqlalchemy.orm import relationship
from database import Base

# ── Junction tables ───────────────────────────────────────────────────────────

transaction_tags = Table(
    "transaction_tags",
    Base.metadata,
    Column("transaction_id", String, ForeignKey("transactions.id", ondelete="CASCADE"), primary_key=True),
    Column("tag_id", String, ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True),
)

recurring_tags = Table(
    "recurring_tags",
    Base.metadata,
    Column("recurring_id", String, ForeignKey("recurring_transactions.id", ondelete="CASCADE"), primary_key=True),
    Column("tag_id", String, ForeignKey("tags.id", ondelete="CASCADE"), primary_key=True),
)

transaction_projects = Table(
    "transaction_projects",
    Base.metadata,
    Column("transaction_id", String, ForeignKey("transactions.id", ondelete="CASCADE"), primary_key=True),
    Column("project_id", String, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True),
)

split_projects = Table(
    "split_projects",
    Base.metadata,
    Column("split_id", String, ForeignKey("transaction_splits.id", ondelete="CASCADE"), primary_key=True),
    Column("project_id", String, ForeignKey("projects.id", ondelete="CASCADE"), primary_key=True),
)

# ── Models ────────────────────────────────────────────────────────────────────

class Account(Base):
    __tablename__ = "accounts"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String, nullable=False)
    type = Column(SAEnum("checking", "savings", "credit_card", "cash", "investment", name="account_type"), nullable=False)
    balance = Column(Float, default=0.0, nullable=False)
    # Balance (or debt, if negative) the account started with; not income or expense.
    opening_balance = Column(Float, nullable=False, default=0.0, server_default="0")
    color = Column(String, nullable=False, default="#3b82f6")
    billing_cycle_day = Column(Integer, nullable=True)
    # Credit cards: the statement is due this many days after the closing day
    payment_due_days = Column(Integer, nullable=True)
    currency = Column(String, nullable=False, default="EUR", server_default="EUR")
    # A sub-account partitions money within its parent (one level deep)
    parent_id = Column(String, ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    # Inactive accounts stay in history but are folded away in lists and pickers
    is_active = Column(Boolean, nullable=False, default=True, server_default="1")
    # The bank's logo as a small image data URL, fetched once or uploaded
    logo = Column(Text, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    transactions = relationship("Transaction", foreign_keys="Transaction.account_id", back_populates="account")
    to_transactions = relationship("Transaction", foreign_keys="Transaction.to_account_id", back_populates="to_account")


class Category(Base):
    __tablename__ = "categories"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String, nullable=False)
    icon = Column(String, nullable=False, default="💰")
    color = Column(String, nullable=False, default="#6b7280")
    type = Column(SAEnum("income", "expense", "both", name="category_type"), nullable=False, default="both")

    transactions = relationship("Transaction", back_populates="category")
    budgets = relationship("Budget", back_populates="category")


class Tag(Base):
    __tablename__ = "tags"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String, nullable=False, unique=True)
    color = Column(String, nullable=False, default="#6b7280")

    transactions = relationship("Transaction", secondary=transaction_tags, back_populates="tags")


class Project(Base):
    __tablename__ = "projects"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String, nullable=False)
    description = Column(String, nullable=True)
    icon = Column(String, nullable=False, default="📁")
    color = Column(String, nullable=False, default="#6366f1")
    status = Column(
        SAEnum("planned", "active", "completed", "on_hold", name="project_status"),
        nullable=False, default="planned"
    )
    start_date = Column(String, nullable=True)   # YYYY-MM-DD
    end_date = Column(String, nullable=True)     # YYYY-MM-DD
    budget = Column(Float, nullable=True)        # optional planned budget
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    transactions = relationship("Transaction", secondary=transaction_projects, back_populates="projects")
    splits = relationship("TransactionSplit", secondary=split_projects, back_populates="projects")


class Transaction(Base):
    __tablename__ = "transactions"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    date = Column(String, nullable=False)
    time = Column(String, nullable=True)  # HH:MM, 24h
    billing_date = Column(String, nullable=True)
    amount = Column(Float, nullable=False)
    type = Column(SAEnum("income", "expense", "transfer", "refund", name="transaction_type"), nullable=False)
    category_id = Column(String, ForeignKey("categories.id", ondelete="SET NULL"), nullable=True)
    account_id = Column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False)
    to_account_id = Column(String, ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    payee = Column(String, nullable=False, default="")
    notes = Column(String, nullable=True)
    # True cost: on an expense, the part spent on other people; on income, money paid back to me
    for_others = Column(Float, nullable=False, default=0)
    paid_back = Column(Boolean, nullable=False, default=False)
    recurring_id = Column(String, ForeignKey("recurring_transactions.id", ondelete="SET NULL"), nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    @property
    def own_ratio(self) -> float:
        """Share of an expense that was mine (1.0 unless part of it was for others)."""
        if self.type != "expense" or not self.for_others or self.amount <= 0:
            return 1.0
        return max(0.0, 1.0 - self.for_others / self.amount)

    account = relationship("Account", foreign_keys=[account_id], back_populates="transactions")
    to_account = relationship("Account", foreign_keys=[to_account_id], back_populates="to_transactions")
    category = relationship("Category", back_populates="transactions")
    tags = relationship("Tag", secondary=transaction_tags, back_populates="transactions")
    recurring = relationship("RecurringTransaction", back_populates="transactions")
    splits = relationship("TransactionSplit", back_populates="transaction", cascade="all, delete-orphan")
    projects = relationship("Project", secondary=transaction_projects, back_populates="transactions")
    # On a refund: which originals it covers. On an original: which refunds it received.
    refund_allocations = relationship(
        "RefundLink", foreign_keys="RefundLink.refund_id",
        back_populates="refund", cascade="all, delete-orphan",
    )
    refunded_by = relationship(
        "RefundLink", foreign_keys="RefundLink.original_id",
        back_populates="original", cascade="all, delete-orphan",
    )


class RefundLink(Base):
    __tablename__ = "refund_links"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    refund_id = Column(String, ForeignKey("transactions.id", ondelete="CASCADE"), nullable=False, index=True)
    original_id = Column(String, ForeignKey("transactions.id", ondelete="CASCADE"), nullable=False, index=True)
    amount = Column(Float, nullable=False)

    refund = relationship("Transaction", foreign_keys=[refund_id], back_populates="refund_allocations")
    original = relationship("Transaction", foreign_keys=[original_id], back_populates="refunded_by")


class TransactionSplit(Base):
    __tablename__ = "transaction_splits"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    transaction_id = Column(String, ForeignKey("transactions.id", ondelete="CASCADE"), nullable=False)
    amount = Column(Float, nullable=False)
    category_id = Column(String, ForeignKey("categories.id", ondelete="SET NULL"), nullable=True)
    notes = Column(String, nullable=True)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    transaction = relationship("Transaction", back_populates="splits")
    category = relationship("Category")
    projects = relationship("Project", secondary=split_projects, back_populates="splits")


class RecurringTransaction(Base):
    __tablename__ = "recurring_transactions"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    name = Column(String, nullable=False)
    amount = Column(Float, nullable=False)
    type = Column(SAEnum("income", "expense", "transfer", name="recurring_type"), nullable=False)
    category_id = Column(String, ForeignKey("categories.id", ondelete="SET NULL"), nullable=True)
    account_id = Column(String, ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False)
    to_account_id = Column(String, ForeignKey("accounts.id", ondelete="SET NULL"), nullable=True)
    payee = Column(String, nullable=False, default="")
    notes = Column(String, nullable=True)
    frequency = Column(
        SAEnum("daily", "weekly", "monthly", "yearly", "custom", name="recurrence_frequency"),
        nullable=False, default="monthly"
    )
    custom_interval_days = Column(Integer, nullable=True)
    start_date = Column(String, nullable=False)
    end_date = Column(String, nullable=True)
    next_due_date = Column(String, nullable=False)
    is_active = Column(Boolean, default=True, nullable=False)
    auto_post = Column(Boolean, default=True, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    category = relationship("Category")
    account = relationship("Account", foreign_keys=[account_id])
    to_account = relationship("Account", foreign_keys=[to_account_id])
    transactions = relationship("Transaction", back_populates="recurring")
    tags = relationship("Tag", secondary=recurring_tags)


class Budget(Base):
    __tablename__ = "budgets"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    category_id = Column(String, ForeignKey("categories.id", ondelete="CASCADE"), nullable=False)
    amount = Column(Float, nullable=False)
    month = Column(String, nullable=False)  # YYYY-MM
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    category = relationship("Category", back_populates="budgets")


class ProjectProvision(Base):
    """Money set aside in a month's budget for a project. That month, spending on the
    project counts here instead of in its categories' budgets."""
    __tablename__ = "project_provisions"

    id = Column(String, primary_key=True, default=lambda: str(uuid.uuid4()))
    project_id = Column(String, ForeignKey("projects.id", ondelete="CASCADE"), nullable=False)
    amount = Column(Float, nullable=False)
    month = Column(String, nullable=False)  # YYYY-MM
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)

    project = relationship("Project")


class BudgetMonth(Base):
    """Months whose budgets have been set up, so carrying budgets over happens only once
    (deleting every budget in a month doesn't bring them back)."""
    __tablename__ = "budget_months"

    month = Column(String, primary_key=True)  # YYYY-MM


class Logo(Base):
    """A logo image, fetched from a website (key = the domain) or uploaded (key = "upload-<id>")."""
    __tablename__ = "logos"

    key = Column(String, primary_key=True)
    content_type = Column(String, nullable=False)
    data = Column(LargeBinary, nullable=False)
    created_at = Column(DateTime, default=datetime.utcnow, nullable=False)


class PayeeLogo(Base):
    """The user's choice of logo for a payee, overriding the guess from its name.
    logo_key None means "no logo for this payee"."""
    __tablename__ = "payee_logos"

    payee = Column(String, primary_key=True)  # lower-cased, single spaces
    logo_key = Column(String, ForeignKey("logos.key", ondelete="SET NULL"), nullable=True)
    domain = Column(String, nullable=True)

