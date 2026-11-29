import os
import hmac
import json
import time
import uuid
import hashlib
import secrets
from datetime import datetime, timezone
from typing import Optional

import httpx
from fastapi import FastAPI, Header, HTTPException, Depends, BackgroundTasks
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field
from sqlalchemy import create_engine, Column, String, Integer, Float, DateTime, Text, ForeignKey
from sqlalchemy.orm import declarative_base, sessionmaker, Session

DATABASE_URL = os.getenv("DATABASE_URL", "sqlite:///./payhook.db")
if DATABASE_URL.startswith("postgres://"):
    DATABASE_URL = DATABASE_URL.replace("postgres://", "postgresql://", 1)

connect_args = {"check_same_thread": False} if DATABASE_URL.startswith("sqlite") else {}
engine = create_engine(DATABASE_URL, connect_args=connect_args)
SessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
Base = declarative_base()

class Merchant(Base):
    __tablename__ = "merchants"
    id = Column(String, primary_key=True, default=lambda: f"merch_{uuid.uuid4().hex[:10]}")
    name = Column(String, nullable=False)
    api_key_prefix = Column(String, nullable=False)
    api_key_hash = Column(String, unique=True, nullable=False)
    webhook_secret = Column(String, nullable=False)
    webhook_url = Column(String, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

class Transaction(Base):
    __tablename__ = "transactions"
    id = Column(String, primary_key=True, default=lambda: f"tx_{uuid.uuid4().hex[:12]}")
    merchant_id = Column(String, ForeignKey("merchants.id"), nullable=False)
    idempotency_key = Column(String, nullable=False)
    amount = Column(Float, nullable=False)
    currency = Column(String, default="INR")
    customer_email = Column(String, nullable=False)
    status = Column(String, nullable=False)
    failure_reason = Column(String, nullable=True)
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

class WebhookDelivery(Base):
    __tablename__ = "webhook_deliveries"
    id = Column(String, primary_key=True, default=lambda: f"wh_{uuid.uuid4().hex[:12]}")
    transaction_id = Column(String, ForeignKey("transactions.id"), nullable=False)
    merchant_id = Column(String, ForeignKey("merchants.id"), nullable=False)
    event_type = Column(String, nullable=False)
    target_url = Column(String, nullable=False)
    payload_json = Column(Text, nullable=False)
    signature = Column(String, nullable=False)
    http_status = Column(Integer, nullable=True)
    response_body = Column(Text, nullable=True)
    attempt_count = Column(Integer, default=1)
    status = Column(String, default="pending")
    created_at = Column(DateTime, default=lambda: datetime.now(timezone.utc))

Base.metadata.create_all(bind=engine)

app = FastAPI(title="PayHook Sandbox API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

def get_db():
    db = SessionLocal()
    try:
        yield db
    finally:
        db.close()

def hash_key(raw_key: str) -> str:
    return hashlib.sha256(raw_key.encode()).hexdigest()

def sign_payload(secret: str, timestamp: str, body: str) -> str:
    signed_content = f"{timestamp}.{body}".encode()
    return hmac.new(secret.encode(), signed_content, hashlib.sha256).hexdigest()

class MerchantCreate(BaseModel):
    name: str = Field(..., min_length=2, max_length=60)
    webhook_url: Optional[str] = None

class WebhookConfigUpdate(BaseModel):
    webhook_url: str

class PaymentIntentCreate(BaseModel):
    amount: float = Field(..., gt=0)
    currency: str = "INR"
    customer_email: str
    simulate_outcome: str = "succeeded"

def get_current_merchant(x_api_key: str = Header(...), db: Session = Depends(get_db)) -> Merchant:
    merchant = db.query(Merchant).filter(Merchant.api_key_hash == hash_key(x_api_key)).first()
    if not merchant:
        raise HTTPException(status_code=401, detail="Invalid X-API-Key")
    return merchant

async def deliver_webhook(delivery_id: str):
    db = SessionLocal()
    try:
        delivery = db.query(WebhookDelivery).filter(WebhookDelivery.id == delivery_id).first()
        if not delivery:
            return
        timestamp = str(int(time.time()))
        headers = {
            "Content-Type": "application/json",
            "X-PayHook-Event": delivery.event_type,
            "X-PayHook-Signature": f"t={timestamp},v1={delivery.signature}",
            "X-PayHook-Delivery-Id": delivery.id,
        }
        async with httpx.AsyncClient(timeout=5.0) as client:
            resp = await client.post(delivery.target_url, content=delivery.payload_json, headers=headers)
            delivery.http_status = resp.status_code
            delivery.response_body = resp.text[:500]
            delivery.status = "delivered" if 200 <= resp.status_code < 300 else "failed"
    except Exception as exc:
        if delivery:
            delivery.http_status = 0
            delivery.response_body = str(exc)[:500]
            delivery.status = "failed"
    finally:
        db.commit()
        db.close()

@app.get("/health")
def health():
    return {"status": "ok", "service": "payhook-sandbox"}

@app.post("/api/merchants")
def create_merchant(data: MerchantCreate, db: Session = Depends(get_db)):
    raw_api_key = f"pk_test_{secrets.token_hex(16)}"
    wh_secret = f"whsec_{secrets.token_hex(16)}"
    merchant = Merchant(
        name=data.name,
        api_key_prefix=raw_api_key[:14] + "...",
        api_key_hash=hash_key(raw_api_key),
        webhook_secret=wh_secret,
        webhook_url=data.webhook_url.replace("http://127.0.0.1:8000", os.getenv("RENDER_EXTERNAL_URL", "http://127.0.0.1:8000")) if data.webhook_url else None,
    )
    db.add(merchant)
    db.commit()
    db.refresh(merchant)
    return {
        "merchant_id": merchant.id,
        "name": merchant.name,
        "api_key": raw_api_key,
        "webhook_secret": wh_secret,
        "webhook_url": merchant.webhook_url,
    }

@app.patch("/api/merchants/webhook")
def update_webhook_url(
    data: WebhookConfigUpdate,
    merchant: Merchant = Depends(get_current_merchant),
    db: Session = Depends(get_db),
):
    merchant.webhook_url = data.webhook_url.replace("http://127.0.0.1:8000", os.getenv("RENDER_EXTERNAL_URL", "http://127.0.0.1:8000"))
    db.commit()
    return {"status": "updated", "webhook_url": merchant.webhook_url}

@app.post("/api/v1/payments")
def create_payment(
    payload: PaymentIntentCreate,
    background_tasks: BackgroundTasks,
    idempotency_key: str = Header(..., alias="Idempotency-Key"),
    merchant: Merchant = Depends(get_current_merchant),
    db: Session = Depends(get_db),
):
    existing_tx = (
        db.query(Transaction)
        .filter(Transaction.merchant_id == merchant.id, Transaction.idempotency_key == idempotency_key)
        .first()
    )
    if existing_tx:
        return {"idempotent_replay": True, "transaction": existing_tx}

    status_map = {
        "succeeded": ("succeeded", None, "payment.succeeded"),
        "insufficient_funds": ("failed", "Card declined: insufficient funds", "payment.failed"),
        "timeout": ("failed", "Upstream bank gateway timeout", "payment.failed"),
    }
    tx_status, reason, event_type = status_map.get(
        payload.simulate_outcome, ("succeeded", None, "payment.succeeded")
    )

    tx = Transaction(
        merchant_id=merchant.id,
        idempotency_key=idempotency_key,
        amount=payload.amount,
        currency=payload.currency,
        customer_email=payload.customer_email,
        status=tx_status,
        failure_reason=reason,
    )
    db.add(tx)
    db.commit()
    db.refresh(tx)

    if merchant.webhook_url:
        event_body = json.dumps({
            "id": f"evt_{uuid.uuid4().hex[:12]}",
            "type": event_type,
            "created": int(time.time()),
            "data": {
                "transaction_id": tx.id,
                "amount": tx.amount,
                "currency": tx.currency,
                "customer_email": tx.customer_email,
                "status": tx.status,
                "failure_reason": tx.failure_reason,
            },
        })
        sig = sign_payload(merchant.webhook_secret, str(int(time.time())), event_body)
        delivery = WebhookDelivery(
            transaction_id=tx.id,
            merchant_id=merchant.id,
            event_type=event_type,
            target_url=merchant.webhook_url,
            payload_json=event_body,
            signature=sig,
        )
        db.add(delivery)
        db.commit()
        db.refresh(delivery)
        background_tasks.add_task(deliver_webhook, delivery.id)

    return {"idempotent_replay": False, "transaction": tx}

@app.get("/api/v1/dashboard")
def get_dashboard_data(merchant: Merchant = Depends(get_current_merchant), db: Session = Depends(get_db)):
    txs = (
        db.query(Transaction)
        .filter(Transaction.merchant_id == merchant.id)
        .order_by(Transaction.created_at.desc())
        .limit(25)
        .all()
    )
    deliveries = (
        db.query(WebhookDelivery)
        .filter(WebhookDelivery.merchant_id == merchant.id)
        .order_by(WebhookDelivery.created_at.desc())
        .limit(25)
        .all()
    )
    return {
        "merchant": {
            "id": merchant.id,
            "name": merchant.name,
            "webhook_url": merchant.webhook_url,
            "webhook_secret": merchant.webhook_secret,
        },
        "transactions": txs,
        "webhooks": deliveries,
    }

@app.post("/api/v1/webhooks/{delivery_id}/retry")
def retry_webhook(
    delivery_id: str,
    background_tasks: BackgroundTasks,
    merchant: Merchant = Depends(get_current_merchant),
    db: Session = Depends(get_db),
):
    delivery = (
        db.query(WebhookDelivery)
        .filter(WebhookDelivery.id == delivery_id, WebhookDelivery.merchant_id == merchant.id)
        .first()
    )
    if not delivery:
        raise HTTPException(status_code=404, detail="Webhook delivery not found")
    delivery.attempt_count += 1
    delivery.status = "retrying"
    db.commit()
    background_tasks.add_task(deliver_webhook, delivery.id)
    return {"status": "retry_queued", "attempt": delivery.attempt_count}

@app.post("/api/receiver/success")
async def mock_merchant_receiver_ok():
    return {"received": True, "message": "Order fulfilled by merchant server"}

@app.post("/api/receiver/fail")
async def mock_merchant_receiver_fail():
    raise HTTPException(status_code=500, detail="Simulated merchant server crash")
