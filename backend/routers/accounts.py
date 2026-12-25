from fastapi import APIRouter, BackgroundTasks, Depends, HTTPException
from sqlalchemy.orm import Session
from typing import List, Optional
from database import get_db
from models import Account, Transaction
from schemas import AccountCreate, AccountUpdate, AccountRead
from routers.logos import fetch_for_new_account
import calendar
from datetime import date, timedelta
from clock import local_today

router = APIRouter()


def recalculate_balance(db: Session, account_id: str) -> float:
    """Recompute account balance from all transactions."""
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        return 0.0

    balance = account.opening_balance or 0.0
    transactions = db.query(Transaction).filter(
        (Transaction.account_id == account_id) | (Transaction.to_account_id == account_id)
    ).all()

    for txn in transactions:
        if txn.type == "income" and txn.account_id == account_id:
            balance += txn.amount
        elif txn.type == "expense" and txn.account_id == account_id:
            balance -= txn.amount
        elif txn.type == "refund" and txn.account_id == account_id:
            balance += txn.amount
        elif txn.type == "transfer":
            if txn.account_id == account_id:
                balance -= txn.amount
            elif txn.to_account_id == account_id:
                balance += txn.amount

    account.balance = round(balance, 2) + 0.0  # + 0.0 turns -0.0 into 0.0
    return account.balance


MAX_LOGO_CHARS = 400_000


def check_logo(logo: Optional[str]):
    if logo and (not logo.startswith("data:image/") or len(logo) > MAX_LOGO_CHARS):
        raise HTTPException(status_code=400, detail="The logo must be a small image")


def check_parent(db: Session, parent_id: Optional[str], account: Optional[Account], currency: str):
    """A sub-account sits under a main account in the same currency, one level deep."""
    if not parent_id:
        return
    parent = db.get(Account, parent_id)
    if not parent:
        raise HTTPException(status_code=404, detail="Parent account not found")
    if account and parent.id == account.id:
        raise HTTPException(status_code=400, detail="An account can't be its own sub-account")
    if parent.parent_id:
        raise HTTPException(status_code=400, detail="Sub-accounts can't have sub-accounts")
    if account and db.query(Account).filter(Account.parent_id == account.id).count():
        raise HTTPException(status_code=400, detail="This account has sub-accounts, so it can't be one")
    if parent.currency != currency:
        raise HTTPException(status_code=400, detail="A sub-account needs the same currency as its main account")


@router.get("", response_model=List[AccountRead])
def list_accounts(db: Session = Depends(get_db)):
    return db.query(Account).order_by(Account.created_at).all()


@router.post("", response_model=AccountRead)
def create_account(data: AccountCreate, background: BackgroundTasks, db: Session = Depends(get_db)):
    import uuid
    check_parent(db, data.parent_id, None, data.currency)
    check_logo(data.logo)
    account = Account(
        id=str(uuid.uuid4()),
        name=data.name,
        type=data.type,
        balance=data.opening_balance,
        opening_balance=data.opening_balance,
        color=data.color,
        billing_cycle_day=data.billing_cycle_day,
        payment_due_days=data.payment_due_days,
        currency=data.currency,
        parent_id=data.parent_id,
        is_active=data.is_active,
        logo=data.logo,
    )
    db.add(account)
    db.commit()
    db.refresh(account)
    if not account.logo:
        background.add_task(fetch_for_new_account, account.id)  # its bank's logo, if the name says
    return account


@router.get("/{account_id}", response_model=AccountRead)
def get_account(account_id: str, db: Session = Depends(get_db)):
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    return account


@router.put("/{account_id}", response_model=AccountRead)
def update_account(account_id: str, data: AccountUpdate, db: Session = Depends(get_db)):
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    changes = data.model_dump(exclude_none=True)
    if "parent_id" in data.model_fields_set:
        changes["parent_id"] = data.parent_id or None
        check_parent(db, changes["parent_id"], account, changes.get("currency", account.currency))
    if "logo" in data.model_fields_set:
        changes["logo"] = data.logo or None
        check_logo(changes["logo"])
    if "parent_id" not in data.model_fields_set and "currency" in changes and account.parent_id:
        check_parent(db, account.parent_id, account, changes["currency"])
    # These can be cleared: sent as null they remove the setting
    for field in ("billing_cycle_day", "payment_due_days"):
        if field in data.model_fields_set:
            changes[field] = getattr(data, field) or None
    for field, value in changes.items():
        setattr(account, field, value)
    if data.opening_balance is not None:
        recalculate_balance(db, account_id)
    db.commit()
    db.refresh(account)
    return account


@router.delete("/{account_id}")
def delete_account(account_id: str, db: Session = Depends(get_db)):
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    # Its sub-accounts become main accounts
    db.query(Account).filter(Account.parent_id == account_id).update({Account.parent_id: None})
    db.delete(account)
    db.commit()
    return {"ok": True}


# ── Credit card statements ────────────────────────────────────────────────────

def _close_in(year: int, month: int, day: int) -> date:
    """The closing date in a month; a day past the month's end closes on its last day."""
    return date(year, month, min(day, calendar.monthrange(year, month)[1]))


def _shift(d: date, months: int, day: int) -> date:
    idx = d.year * 12 + d.month - 1 + months
    return _close_in(idx // 12, idx % 12 + 1, day)


def _cycle_date(t: Transaction) -> str:
    """An entry counts on its billing date when it has one (same rule as the app)."""
    return t.billing_date or t.date


def _effect(t: Transaction, account_id: str) -> float:
    if t.type == "transfer":
        return (t.amount if t.to_account_id == account_id else 0.0) - (t.amount if t.account_id == account_id else 0.0)
    if t.account_id != account_id:
        return 0.0
    return -t.amount if t.type == "expense" else t.amount


def card_statements(db: Session, account: Account, today: date, count: int = 12) -> list:
    """Closed billing cycles, newest first: what was owed at the closing date, what has
    been paid towards it since (payments up to the next closing date), and what's left."""
    day = account.billing_cycle_day
    if account.type != "credit_card" or not day:
        return []
    txns = db.query(Transaction).filter(
        (Transaction.account_id == account.id) | (Transaction.to_account_id == account.id)
    ).all()
    if not txns:
        return []
    first = min(_cycle_date(t) for t in txns)
    current_close = _close_in(today.year, today.month, day)
    if today > current_close:
        current_close = _shift(today, 1, day)

    out = []
    for k in range(1, count + 1):
        close = _shift(current_close, -k, day)
        if close.isoformat() < first:
            break  # nothing on the card yet
        start = _shift(close, -1, day) + timedelta(days=1)
        next_close = _shift(close, 1, day)
        c, n = close.isoformat(), next_close.isoformat()
        balance = (account.opening_balance or 0.0) + sum(_effect(t, account.id) for t in txns if _cycle_date(t) <= c)
        owed = round(-balance, 2)
        payments = sorted(
            ({"date": t.date, "amount": t.amount, "id": t.id, "from_account_id": t.account_id} for t in txns
             if t.type == "transfer" and t.to_account_id == account.id and c < _cycle_date(t) <= n),
            key=lambda p: p["date"],
        )
        paid = round(sum(p["amount"] for p in payments), 2)
        remaining = round(max(0.0, owed - paid), 2)
        due = close + timedelta(days=account.payment_due_days) if account.payment_due_days else None
        status = (
            "nothing_owed" if owed <= 0.005
            else "paid" if remaining <= 0.005
            else "partly_paid" if paid > 0.005
            else "unpaid"
        )
        out.append({
            "account_id": account.id,
            "account_name": account.name,
            "start": start.isoformat(),
            "close": c,
            "due": due.isoformat() if due else None,
            "owed": owed,
            "paid": paid,
            "remaining": remaining,
            # Paid more than was owed: the extra sits on the card as credit
            "overpaid": round(max(0.0, paid - max(owed, 0.0)), 2),
            "status": status,
            "overdue": bool(due and today > due and remaining > 0.005),
            "payments": payments,
        })
    return out


@router.get("/statements/open")
def open_statements(today: Optional[str] = None, db: Session = Depends(get_db)):
    """Each active card's latest closed statement that still has something left to pay."""
    t = local_today(today)
    out = []
    for account in db.query(Account).filter(Account.type == "credit_card", Account.is_active == True).all():  # noqa: E712
        latest = card_statements(db, account, t, count=1)
        if latest and latest[0]["remaining"] > 0.005:
            out.append(latest[0])
    return out


@router.get("/{account_id}/statements")
def account_statements(account_id: str, today: Optional[str] = None, count: int = 12, db: Session = Depends(get_db)):
    account = db.query(Account).filter(Account.id == account_id).first()
    if not account:
        raise HTTPException(status_code=404, detail="Account not found")
    return card_statements(db, account, local_today(today), max(1, min(count, 60)))
