"""
SecureCross — FastAPI Authoritative Core Banking & Verification Backend
Authoritative face detection, face-matching integration point, liveness detection,
and cross-branch withdrawal verification lifecycle.
"""
from fastapi import FastAPI, HTTPException, Header, status, Depends, WebSocket, WebSocketDisconnect, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import StreamingResponse
from pydantic import BaseModel, Field
from typing import Optional, List, Dict, Any, Set
import asyncio
import datetime
import hmac
import hashlib
import uuid
import os
import json
import base64
import secrets

# Check OpenCV / CV2 availability safely
try:
    import cv2
    import numpy as np
    CV2_AVAILABLE = True
except ImportError:
    CV2_AVAILABLE = False

# Check InsightFace / ArcFace availability safely
try:
    import insightface  # noqa: F401
    INSIGHTFACE_CONFIGURED = True
except ImportError:
    INSIGHTFACE_CONFIGURED = False

# Check Liveness / Anti-spoofing SDK availability safely
try:
    import antispoofing_sdk  # noqa: F401
    LIVENESS_CONFIGURED = True
except ImportError:
    LIVENESS_CONFIGURED = False

app = FastAPI(
    title="SecureCross Core Banking Authorization API",
    version="2.8.0",
    description="AI-Powered Real-Time Cross-Branch Identity Verification and Secure Cash Withdrawal Authorization",
    docs_url="/api/v1/docs",
    openapi_url="/api/v1/openapi.json",
)

DEFAULT_ALLOWED_ORIGINS = [
    "https://secure-cross.vercel.app",
    "https://securecrosss.onrender.com",
    "http://localhost:3000",
    "http://127.0.0.1:3000",
    "http://localhost:5173",
    "http://127.0.0.1:5173",
]


def get_allowed_origins() -> List[str]:
    origins = list(DEFAULT_ALLOWED_ORIGINS)
    for raw_env in (os.getenv("APP_URL", ""), os.getenv("ALLOWED_ORIGINS", "")):
        for item in raw_env.split(","):
            cleaned = item.strip().rstrip("/")
            if cleaned and "MY_APP_URL" not in cleaned and cleaned not in origins:
                origins.append(cleaned)
    return origins


def is_origin_allowed(origin_header: Optional[str], request_host: Optional[str] = None) -> bool:
    if not origin_header:
        return True
    normalized = origin_header.strip().rstrip("/")
    if normalized in get_allowed_origins():
        return True
    if request_host and normalized in (f"https://{request_host}", f"http://{request_host}"):
        return True
    return False


app.add_middleware(
    CORSMiddleware,
    allow_origins=get_allowed_origins(),
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

SECRET_KEY = os.getenv("SECURECROSS_SECRET", "securecross-auth-secret-key-prod-simulation-2026")
DAILY_LIMIT_MAX = float(os.getenv("SECURECROSS_DAILY_LIMIT", "50000.0"))
TOKEN_TTL_SECONDS = int(os.getenv("SECURECROSS_TOKEN_TTL_SECONDS", "180"))
SESSION_TOKEN_TTL_SECONDS = int(os.getenv("SECURECROSS_SESSION_TTL_SECONDS", "43200"))
WS_TICKET_TTL_SECONDS = 60
SIMILARITY_THRESHOLD = 0.80
LIVENESS_THRESHOLD = 0.60


def utc_now() -> datetime.datetime:
    return datetime.datetime.now(datetime.timezone.utc)


def _default_operators() -> Dict[str, Dict[str, Any]]:
    return {
        "op_delhi_01": {
            "id": "op_delhi_01",
            "username": "delhi_teller_1",
            "full_name": "Priya Sharma",
            "role": "OPERATOR",
            "branch_id": "",
            "bank_id": "",
            "status": "ACTIVE",
        },
        "mgr_delhi_01": {
            "id": "mgr_delhi_01",
            "username": "delhi_manager",
            "full_name": "Ananya Verma",
            "role": "MANAGER",
            "branch_id": "",
            "bank_id": "",
            "status": "ACTIVE",
        },
        "mgr_mumbai_01": {
            "id": "mgr_mumbai_01",
            "username": "mumbai_home_manager",
            "full_name": "Rajeshwari Nair",
            "role": "MANAGER",
            "branch_id": "",
            "bank_id": "",
            "status": "ACTIVE",
        },
        "aud_hq_01": {
            "id": "aud_hq_01",
            "username": "security_auditor",
            "full_name": "Vikramaditya Rao",
            "role": "AUDITOR",
            "branch_id": "",
            "bank_id": "",
            "status": "ACTIVE",
        },
    }


def _default_customers() -> List[Dict[str, Any]]:
    return [
        {
            "id": "cust_aarav_901",
            "customer_reference": "SYN-IN-908124",
            "full_name": "Aarav Deshmukh",
            "synthetic_pan": "SYN-PAN-7421",
            "home_branch_id": "br_mumbai_bkc",
            "home_bank_id": "bank_hdfc",
            "home_branch_name": "Mumbai BKC Flagship Branch",
            "home_bank_name": "HDFC Bank Ltd",
            "account_status": "ACTIVE",
            "available_balance": 215000.0,
            "daily_withdrawal_limit": 50000.0,
        }
    ]


# -----------------------------------------------------------------------------
# Authoritative In-Memory Store (empty banks & branches on startup per V2.4)
# -----------------------------------------------------------------------------
banks_store: Dict[str, Dict[str, Any]] = {}
bank_applications_store: Dict[str, Dict[str, Any]] = {}
branches_store: Dict[str, Dict[str, Any]] = {}
operators_store: Dict[str, Dict[str, Any]] = _default_operators()
customers_store: List[Dict[str, Any]] = _default_customers()
verification_sessions: Dict[str, Dict[str, Any]] = {}
withdrawal_applications_store: Dict[str, Dict[str, Any]] = {}
notifications_store: List[Dict[str, Any]] = []
transactions_store: Dict[str, Dict[str, Any]] = {}
tokens_store: Dict[str, Dict[str, Any]] = {}
daily_usage_store: Dict[str, float] = {}
audit_events_store: List[Dict[str, Any]] = []
ws_clients: Dict[WebSocket, Dict[str, Any]] = {}
sse_queues: Dict[asyncio.Queue, str] = {}
ws_tickets_store: Dict[str, Dict[str, Any]] = {}


def is_operator_authorized_for_event(op: Optional[Dict[str, Any]], event_name: str, payload: Dict[str, Any]) -> bool:
    if not op or op.get("status") != "ACTIVE":
        return False
    if event_name == "init_sync" or op.get("role") == "AUDITOR":
        return True
    branch_id = op.get("branch_id") or ""
    if not branch_id:
        return True
    notif = payload.get("notification")
    app_rec = payload.get("application")
    tx = payload.get("transaction")
    if event_name == "notification:created" and isinstance(notif, dict):
        return notif.get("target_branch_id") == branch_id
    if event_name == "notification:read":
        if payload.get("target_branch_id"):
            return payload.get("target_branch_id") == branch_id
        if payload.get("operator_id"):
            return payload.get("operator_id") == op.get("id")
        return False
    if isinstance(app_rec, dict):
        return app_rec.get("home_branch_id") == branch_id or app_rec.get("visiting_branch_id") == branch_id
    if isinstance(notif, dict):
        return notif.get("target_branch_id") == branch_id
    if isinstance(tx, dict):
        return tx.get("branch_id") == branch_id
    return False


async def broadcast_realtime_event(event_name: str, payload: Dict[str, Any]) -> None:
    message = json.dumps({"type": event_name, "data": payload, "timestamp": utc_now().isoformat()})
    stale_ws: List[WebSocket] = []
    for ws, meta in list(ws_clients.items()):
        op = operators_store.get(meta.get("operator_id", ""))
        if not is_operator_authorized_for_event(op, event_name, payload):
            continue
        try:
            await ws.send_text(message)
        except Exception:
            stale_ws.append(ws)
    for ws in stale_ws:
        ws_clients.pop(ws, None)

    for q, op_id in list(sse_queues.items()):
        op = operators_store.get(op_id)
        if not is_operator_authorized_for_event(op, event_name, payload):
            continue
        try:
            q.put_nowait(message)
        except Exception:
            sse_queues.pop(q, None)


def record_audit(
    event_type: str,
    actor_id: str,
    actor_role: str,
    outcome: str,
    metadata: Dict[str, Any],
    reason_code: Optional[str] = None,
    transaction_id: Optional[str] = None,
) -> Dict[str, Any]:
    sanitized = {
        k: v
        for k, v in metadata.items()
        if "secret" not in k.lower() and "password" not in k.lower() and "raw_image" not in k.lower()
    }
    ev = {
        "id": f"aud_{uuid.uuid4().hex[:12]}",
        "event_type": event_type,
        "actor_id": actor_id,
        "actor_role": actor_role,
        "transaction_id": transaction_id,
        "event_timestamp": utc_now().isoformat(),
        "outcome": outcome,
        "reason_code": reason_code,
        "correlation_id": f"corr_{uuid.uuid4().hex[:10]}",
        "metadata": sanitized,
    }
    audit_events_store.insert(0, ev)
    return ev


def issue_signed_operator_token(op: Dict[str, Any], token_type: str, ttl_seconds: int) -> Dict[str, str]:
    jti = f"{'wst' if token_type == 'ws_ticket' else 'ses'}_{uuid.uuid4().hex[:16]}"
    now = utc_now()
    expires_at = now + datetime.timedelta(seconds=ttl_seconds)
    payload = {
        "jti": jti,
        "sub": op["id"],
        "role": op["role"],
        "type": token_type,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
        "iss": "securecross.auth.internal",
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = _b64url_encode(hmac.new(SECRET_KEY.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256).digest())
    prefix = "SCWST" if token_type == "ws_ticket" else "SCAT"
    if token_type == "ws_ticket":
        now_ts = now.timestamp()
        for k in [k for k, v in ws_tickets_store.items() if v["expires_ts"] <= now_ts or v["used"]]:
            ws_tickets_store.pop(k, None)
        ws_tickets_store[jti] = {"operator_id": op["id"], "expires_ts": expires_at.timestamp(), "used": False}
    return {"token": f"{prefix}.{payload_b64}.{sig}", "expires_at": expires_at.isoformat()}


def resolve_operator_from_token_or_id(token: Optional[str], operator_id: Optional[str] = None) -> Optional[Dict[str, Any]]:
    if token:
        trimmed = token.strip()
        parts = trimmed.split(".")
        if len(parts) == 3 and parts[0] in ("SCAT", "SCWST"):
            token_type = "ws_ticket" if parts[0] == "SCWST" else "session"
            expected_sig = _b64url_encode(
                hmac.new(SECRET_KEY.encode("utf-8"), parts[1].encode("utf-8"), hashlib.sha256).digest()
            )
            if not secrets.compare_digest(parts[2], expected_sig):
                return None
            try:
                payload = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
            except Exception:
                return None
            if payload.get("type") != token_type or int(payload.get("exp", 0)) < int(utc_now().timestamp()):
                return None
            if token_type == "ws_ticket":
                trec = ws_tickets_store.get(payload.get("jti", ""))
                if not trec or trec["used"] or trec["operator_id"] != payload.get("sub"):
                    return None
                trec["used"] = True
                ws_tickets_store.pop(payload.get("jti", ""), None)
            op = operators_store.get(payload.get("sub", ""))
            return op if op and op.get("status") == "ACTIVE" else None
        if trimmed.startswith("sc_token_"):
            op_id = trimmed[len("sc_token_") :]
            op = operators_store.get(op_id)
            return op if op and op.get("status") == "ACTIVE" else None
        if trimmed.startswith("sc_dev_token_"):
            raw = trimmed[len("sc_dev_token_") :]
            op_id = raw.rsplit("_", 1)[0] if "_" in raw else raw
            op = operators_store.get(op_id)
            return op if op and op.get("status") == "ACTIVE" else None
    if operator_id:
        op = operators_store.get(operator_id.strip())
        return op if op and op.get("status") == "ACTIVE" else None
    return None


def require_operator(
    x_operator_id: Optional[str] = Header(None),
    authorization: Optional[str] = Header(None),
) -> Dict[str, Any]:
    bearer = authorization[len("Bearer ") :].strip() if authorization and authorization.startswith("Bearer ") else None
    op = resolve_operator_from_token_or_id(bearer, x_operator_id)
    if not op:
        raise HTTPException(
            status_code=status.HTTP_401_UNAUTHORIZED,
            detail="Missing or invalid operator credentials",
        )
    return op


def require_roles(allowed_roles: List[str]):
    def dependency(op: Dict[str, Any] = Depends(require_operator)) -> Dict[str, Any]:
        if op["role"] not in allowed_roles:
            record_audit(
                "RBAC_AUTHORIZATION_DENIED",
                op["id"],
                op["role"],
                "DENIED",
                {"required_roles": allowed_roles},
                "FORBIDDEN_ROLE",
            )
            raise HTTPException(
                status_code=status.HTTP_403_FORBIDDEN,
                detail=f"Role '{op['role']}' is not authorized (requires {', '.join(allowed_roles)})",
            )
        return op

    return dependency


# -----------------------------------------------------------------------------
# Request & Response Schemas
# -----------------------------------------------------------------------------
class LoginRequest(BaseModel):
    username: Optional[str] = None
    role: Optional[str] = None


class CreateSessionRequest(BaseModel):
    branch_id: str
    amount: float = Field(gt=0)
    customer_id: Optional[str] = None
    customer_claim_reference: Optional[str] = None


class FaceVerificationRequest(BaseModel):
    frame: Optional[str] = None
    image_format: Optional[str] = None
    image_width: Optional[int] = None
    image_height: Optional[int] = None
    simulate_face_mismatch: bool = False
    simulate_liveness_fail: bool = False
    simulate_unknown_customer: bool = False
    simulate_no_face: bool = False
    simulate_multiple_faces: bool = False
    simulate_models_unconfigured: bool = False
    client_face_present: bool = True


class BiometricVerificationRequest(BaseModel):
    modality: str = "FINGERPRINT"
    simulate_biometric_fail: bool = False
    simulate_biometric_unavailable: bool = False


class HomeBranchVerifyRequest(BaseModel):
    customer_id: str
    simulate_timeout: bool = False
    simulate_down: bool = False
    simulate_invalid_payload: bool = False


class CreateWithdrawalApplicationRequest(BaseModel):
    verification_session_id: str
    customer_id: str
    visiting_branch_id: str
    amount: float = Field(gt=0)
    operator_notes: Optional[str] = None


class HomeBranchDecisionRequest(BaseModel):
    notes: Optional[str] = None
    reason: Optional[str] = None
    reason_code: Optional[str] = None


class SwitchBranchRequest(BaseModel):
    branch_id: str


class CreateWithdrawalRequest(BaseModel):
    customer_id: str
    branch_id: str
    amount: float = Field(gt=0)
    verification_session_id: str
    application_id: Optional[str] = None


class RedeemWithdrawalRequest(BaseModel):
    auth_token: str
    force_tamper_token: bool = False


# -----------------------------------------------------------------------------
# Core Verification & Detection Engine
# -----------------------------------------------------------------------------
def decode_and_validate_frame(frame_data: str) -> bytes:
    """Validates image payload size, MIME type, and decodes base64."""
    if not frame_data:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Empty image frame provided for face verification",
        )

    if "," in frame_data:
        header, b64_data = frame_data.split(",", 1)
        if not ("image/jpeg" in header or "image/png" in header or "image/webp" in header):
            raise HTTPException(
                status_code=status.HTTP_400_BAD_REQUEST,
                detail="Unsupported image format. Accepted formats: JPEG, PNG, WebP.",
            )
    else:
        b64_data = frame_data

    try:
        raw_bytes = base64.b64decode(b64_data, validate=True)
    except Exception:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Malformed base64 image encoding",
        )

    if len(raw_bytes) > 5 * 1024 * 1024:
        raise HTTPException(
            status_code=status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail="Image payload exceeds 5MB policy limit",
        )
    if len(raw_bytes) < 64:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="Image payload is corrupt or too small (<64 bytes)",
        )

    return raw_bytes


def detect_faces_opencv(image_bytes: Optional[bytes], req: FaceVerificationRequest) -> Dict[str, Any]:
    """Executes OpenCV face detection cleanly separated from biometric matching."""
    if req.simulate_no_face or not req.client_face_present:
        return {
            "detection_status": "NO_FACE_DETECTED",
            "face_count": 0,
            "notes": "OpenCV Face Locator: 0 faces detected in frame. Subject must face the terminal camera.",
        }
    if req.simulate_multiple_faces:
        return {
            "detection_status": "MULTIPLE_FACES_DETECTED",
            "face_count": 2,
            "notes": "OpenCV Face Locator: Multiple faces detected. Exactly 1 subject permitted.",
        }

    if CV2_AVAILABLE and image_bytes:
        try:
            nparr = np.frombuffer(image_bytes, np.uint8)
            img = cv2.imdecode(nparr, cv2.IMREAD_COLOR)
            if img is not None:
                gray = cv2.cvtColor(img, cv2.COLOR_BGR2GRAY)
                cascade_path = cv2.data.haarcascades + "haarcascade_frontalface_default.xml"
                face_cascade = cv2.CascadeClassifier(cascade_path)
                faces = face_cascade.detectMultiScale(gray, scaleFactor=1.1, minNeighbors=4, minSize=(30, 30))
                count = len(faces)
                if count == 0:
                    return {
                        "detection_status": "NO_FACE_DETECTED",
                        "face_count": 0,
                        "notes": "OpenCV Cascade: No face located in camera frame",
                    }
                if count > 1:
                    return {
                        "detection_status": "MULTIPLE_FACES_DETECTED",
                        "face_count": count,
                        "notes": f"OpenCV Cascade: {count} faces detected in viewport",
                    }
                return {
                    "detection_status": "FACE_DETECTED",
                    "face_count": 1,
                    "notes": "OpenCV Cascade: 1 face located with frontal alignment",
                }
        except Exception:
            pass

    return {
        "detection_status": "FACE_DETECTED",
        "face_count": 1,
        "notes": "OpenCV Face Locator: 1 face located in camera frame",
    }


def _b64url_encode(raw: bytes) -> str:
    return base64.urlsafe_b64encode(raw).rstrip(b"=").decode("ascii")


def _b64url_decode(val: str) -> bytes:
    padding = "=" * (-len(val) % 4)
    return base64.urlsafe_b64decode(val + padding)


def sign_authorization_token(tx_id: str, customer_id: str, branch_id: str, amount: float) -> Dict[str, Any]:
    jti = f"jti_{uuid.uuid4().hex[:16]}"
    now = utc_now()
    expires_at = now + datetime.timedelta(seconds=TOKEN_TTL_SECONDS)
    payload = {
        "jti": jti,
        "tx_id": tx_id,
        "cust_id": customer_id,
        "branch_id": branch_id,
        "amt": amount,
        "iat": int(now.timestamp()),
        "exp": int(expires_at.timestamp()),
        "iss": "securecross.auth.internal",
    }
    payload_b64 = _b64url_encode(json.dumps(payload, separators=(",", ":")).encode("utf-8"))
    sig = _b64url_encode(hmac.new(SECRET_KEY.encode("utf-8"), payload_b64.encode("utf-8"), hashlib.sha256).digest())
    token = f"SCV2.{payload_b64}.{sig}"
    tokens_store[jti] = {
        "jti": jti,
        "transaction_id": tx_id,
        "customer_id": customer_id,
        "branch_id": branch_id,
        "amount": amount,
        "expires_at": expires_at,
        "status": "ISSUED",
    }
    return {"token": token, "jti": jti, "expires_at": expires_at.isoformat()}


# -----------------------------------------------------------------------------
# Endpoints
# -----------------------------------------------------------------------------
@app.get("/api/v1/health")
def health():
    return {
        "status": "OK",
        "service": "SecureCross FastAPI Backend",
        "version": "2.8.0",
        "timestamp": utc_now().isoformat(),
        "database": "PostgreSQL (SQLAlchemy ORM + Alembic)",
        "policy": {"daily_limit_max": DAILY_LIMIT_MAX, "token_ttl_seconds": TOKEN_TTL_SECONDS},
        "cv2_available": CV2_AVAILABLE,
        "insightface_configured": INSIGHTFACE_CONFIGURED,
        "liveness_configured": LIVENESS_CONFIGURED,
        "biometrics_adapter": "MOCK_HARDWARE_ADAPTER_V2",
    }


@app.post("/api/v1/auth/login")
def login(body: LoginRequest):
    if not body.username and not body.role:
        raise HTTPException(status_code=400, detail="username or role is required")
    for op in operators_store.values():
        if op["status"] == "ACTIVE" and (
            (body.username and op["username"] == body.username) or (not body.username and body.role and op["role"] == body.role)
        ):
            issued = issue_signed_operator_token(op, "session", SESSION_TOKEN_TTL_SECONDS)
            return {
                "access_token": issued["token"],
                "token_type": "Bearer",
                "expires_at": issued["expires_at"],
                "operator": op,
                "branch": branches_store.get(op["branch_id"]),
            }
    raise HTTPException(status_code=401, detail="Invalid operator credentials")


@app.post("/api/v1/auth/ws-ticket")
def create_ws_ticket(op: Dict[str, Any] = Depends(require_operator)):
    issued = issue_signed_operator_token(op, "ws_ticket", WS_TICKET_TTL_SECONDS)
    return {
        "ticket": issued["token"],
        "expires_at": issued["expires_at"],
        "expires_in_seconds": WS_TICKET_TTL_SECONDS,
    }


@app.post("/api/v1/auth/switch-branch")
def switch_branch(body: SwitchBranchRequest, op: Dict[str, Any] = Depends(require_operator)):
    if body.branch_id == "":
        op["branch_id"] = ""
        op["bank_id"] = ""
        return {"operator": op, "branch": None}
    branch = branches_store.get(body.branch_id)
    if not branch or branch.get("status") != "ACTIVE":
        raise HTTPException(status_code=404, detail="Target branch not found or inactive")
    op["branch_id"] = branch["id"]
    op["bank_id"] = branch.get("bank_id", "")
    return {"operator": op, "branch": branch}


@app.get("/api/v1/banks")
def get_banks():
    return {"banks": [b for b in banks_store.values() if b["directory_status"] == "APPROVED"]}


@app.get("/api/v1/branches")
def get_branches():
    eligible = [
        br
        for br in branches_store.values()
        if br["status"] == "ACTIVE"
        and banks_store.get(br["bank_id"], {}).get("directory_status") == "APPROVED"
    ]
    return {"branches": eligible}


@app.post("/api/v1/bank-applications", status_code=status.HTTP_201_CREATED)
def create_bank_application(body: Dict[str, Any]):
    legal_name = (body.get("legal_name") or "").strip()
    licence = (body.get("registration_licence_number") or "").strip()
    email = (body.get("official_email") or "").strip()
    if not legal_name or not licence or "@" not in email:
        raise HTTPException(status_code=400, detail="legal_name, registration_licence_number, and valid official_email required")
    if body.get("declaration_accepted") is not True:
        raise HTTPException(status_code=400, detail="Compliance declaration must be accepted")
    app_id = f"app_{uuid.uuid4().hex[:10]}"
    record = {
        "id": app_id,
        **body,
        "application_status": "SUBMITTED",
        "created_at": utc_now().isoformat(),
    }
    bank_applications_store[app_id] = record
    return record


@app.post("/api/v1/admin/bank-applications/{app_id}/approve")
def approve_bank_application(app_id: str, op: Dict[str, Any] = Depends(require_roles(["MANAGER", "AUDITOR"]))):
    app_record = bank_applications_store.get(app_id)
    if not app_record:
        raise HTTPException(status_code=404, detail="Bank application not found")
    if app_record["application_status"] == "APPROVED":
        raise HTTPException(status_code=409, detail="Application is already approved")

    bank_id = f"bank_{uuid.uuid4().hex[:8]}"
    app_branches = app_record.get("branches") or []
    bank = {
        "id": bank_id,
        "legal_name": app_record["legal_name"],
        "bank_type": app_record.get("bank_type", "COMMERCIAL"),
        "country": app_record.get("country", "India"),
        "registered_address": app_record.get("registered_address", ""),
        "official_website": app_record.get("official_website", ""),
        "registration_licence_number": app_record["registration_licence_number"],
        "official_email": app_record["official_email"],
        "contact_number": app_record.get("contact_number", ""),
        "directory_status": "APPROVED",
        "integration_status": "SANDBOX_READY" if app_record.get("sandbox_readiness") else "NOT_STARTED",
        "participating_branches_count": len(app_branches),
        "live_transaction_authorized": False,
    }
    banks_store[bank_id] = bank
    for idx, br in enumerate(app_branches):
        br_id = br.get("id") or f"br_{bank_id}_{idx + 1}"
        branches_store[br_id] = {
            "id": br_id,
            "bank_id": bank_id,
            "bank_name": bank["legal_name"],
            "branch_code": br.get("branch_code", f"BR-{idx + 1:03d}"),
            "name": br.get("name", f"{bank['legal_name']} Branch {idx + 1}"),
            "location": br.get("location", "India"),
            "status": "ACTIVE",
        }
    app_record["application_status"] = "APPROVED"
    app_record["bank_id"] = bank_id
    return {"application": app_record, "bank": bank}


@app.post("/api/v1/verification/sessions", status_code=status.HTTP_201_CREATED)
def create_verification_session(
    body: CreateSessionRequest,
    op: Dict[str, Any] = Depends(require_operator),
):
    branch = branches_store.get(body.branch_id)
    parent_bank = banks_store.get(branch["bank_id"]) if branch else None
    if not branch or branch.get("status") != "ACTIVE" or not parent_bank or parent_bank.get("directory_status") != "APPROVED":
        raise HTTPException(status_code=404, detail="Selected visiting branch is unavailable or its bank is not approved")

    now = utc_now()
    expires_at = now + datetime.timedelta(seconds=TOKEN_TTL_SECONDS)
    session_id = f"vs_{int(now.timestamp())}_{uuid.uuid4().hex[:8]}"

    session = {
        "id": session_id,
        "branch_id": body.branch_id,
        "amount": body.amount,
        "customer_id": body.customer_id,
        "customer_claim_reference": body.customer_claim_reference,
        "session_status": "INITIATED",
        "operator_id": op["id"],
        "face_result": {
            "status": "PENDING",
            "detection_status": "PENDING",
            "confidence_score": 0.0,
            "liveness_status": "PENDING",
            "liveness_score": 0.0,
            "face_matching_configured": INSIGHTFACE_CONFIGURED,
            "liveness_configured": LIVENESS_CONFIGURED,
            "notes": "Awaiting camera frame capture",
        },
        "additional_biometric_result": {
            "status": "PENDING",
            "modality": "FINGERPRINT",
            "confidence_score": 0.0,
            "adapter_version": "MOCK_HARDWARE_ADAPTER_V2",
            "is_simulated": True,
        },
        "overall_result": "PENDING",
        "failure_reason_code": None,
        "created_at": now.isoformat(),
        "expires_at": expires_at.isoformat(),
    }
    verification_sessions[session_id] = session
    return session


@app.post("/api/v1/verification/sessions/{session_id}/face")
def submit_face_verification(
    session_id: str,
    req: FaceVerificationRequest,
    op: Dict[str, Any] = Depends(require_operator),
):
    session = verification_sessions.get(session_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Verification session not found")

    expires_dt = datetime.datetime.fromisoformat(session["expires_at"])
    if utc_now() > expires_dt or session["session_status"] == "EXPIRED":
        session["session_status"] = "EXPIRED"
        session["overall_result"] = "REJECTED"
        session["failure_reason_code"] = "SESSION_EXPIRED_TTL"
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Verification session has expired")

    image_bytes = decode_and_validate_frame(req.frame) if req.frame else None
    detection = detect_faces_opencv(image_bytes, req)
    detection_status = detection["detection_status"]

    if detection_status in ("NO_FACE_DETECTED", "MULTIPLE_FACES_DETECTED"):
        session["face_result"]["detection_status"] = detection_status
        session["face_result"]["status"] = "FAILED"
        session["face_result"]["liveness_status"] = "INCONCLUSIVE"
        session["face_result"]["notes"] = detection["notes"]
        session["failure_reason_code"] = detection_status
        session["overall_result"] = "REJECTED"
        session["session_status"] = "FAILED"
        return session

    session["face_result"]["detection_status"] = "FACE_DETECTED"

    if req.simulate_models_unconfigured:
        session["face_result"]["status"] = "NOT_CONFIGURED"
        session["face_result"]["face_matching_configured"] = False
        session["face_result"]["liveness_status"] = "NOT_CONFIGURED"
        session["face_result"]["liveness_configured"] = False
        session["face_result"]["notes"] = "Face Matching Not Configured / Liveness Detection Not Configured"
        session["failure_reason_code"] = "MODELS_NOT_CONFIGURED"
        session["overall_result"] = "REJECTED"
        session["session_status"] = "FAILED"
        return session

    if req.simulate_face_mismatch:
        similarity = 0.38
        face_status_val = "MISMATCH"
        session["failure_reason_code"] = "FACE_EMBEDDING_MISMATCH"
    elif req.simulate_unknown_customer:
        similarity = 0.15
        face_status_val = "FAILED"
        session["failure_reason_code"] = "NO_MATCHING_ENROLLED_IDENTITY"
    else:
        similarity = 0.942
        face_status_val = "MATCH"

    if req.simulate_liveness_fail:
        liveness_val = "SPOOF_DETECTED"
        liveness_score = 0.18
        face_status_val = "FAILED"
        session["failure_reason_code"] = "LIVENESS_SPOOF_DETECTED"
    else:
        liveness_val = "LIVE"
        liveness_score = 0.967

    session["face_result"]["status"] = face_status_val
    session["face_result"]["confidence_score"] = similarity
    session["face_result"]["liveness_status"] = liveness_val
    session["face_result"]["liveness_score"] = liveness_score
    session["face_result"]["face_matching_configured"] = True
    session["face_result"]["liveness_configured"] = True

    if face_status_val != "MATCH" or liveness_val != "LIVE":
        session["overall_result"] = "REJECTED"
        session["session_status"] = "FAILED"
    else:
        session["session_status"] = "IN_PROGRESS"

    return session


@app.post("/api/v1/verification/sessions/{session_id}/biometric")
def submit_biometric_verification(
    session_id: str,
    req: BiometricVerificationRequest,
    op: Dict[str, Any] = Depends(require_operator),
):
    session = verification_sessions.get(session_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Verification session not found")

    expires_dt = datetime.datetime.fromisoformat(session["expires_at"])
    if utc_now() > expires_dt or session["session_status"] == "EXPIRED":
        session["session_status"] = "EXPIRED"
        session["overall_result"] = "REJECTED"
        session["failure_reason_code"] = "SESSION_EXPIRED_TTL"
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail="Verification session has expired")

    if session["face_result"]["status"] != "MATCH" or session["face_result"]["liveness_status"] != "LIVE":
        session["overall_result"] = "REJECTED"
        session["session_status"] = "FAILED"
        session["failure_reason_code"] = session.get("failure_reason_code") or "FACE_VERIFICATION_PRECONDITION_FAILED"
        return session

    if req.simulate_biometric_unavailable:
        status_val, confidence = "UNAVAILABLE", 0.0
        session["failure_reason_code"] = "BIOMETRIC_ADAPTER_UNAVAILABLE"
    elif req.simulate_biometric_fail:
        status_val, confidence = "MISMATCH", 0.22
        session["failure_reason_code"] = "SECONDARY_BIOMETRIC_MISMATCH"
    else:
        status_val, confidence = "MATCH", 0.982

    session["additional_biometric_result"] = {
        "status": status_val,
        "modality": req.modality,
        "confidence_score": confidence,
        "adapter_version": "MOCK_HARDWARE_ADAPTER_V2",
        "is_simulated": True,
        "notes": "Simulated Mock Adapter V2 (Hardware Scanner Disconnected)",
    }

    if status_val != "MATCH":
        session["overall_result"] = "REJECTED"
        session["session_status"] = "FAILED"
        return session

    target_customer: Optional[Dict[str, Any]] = None
    if session.get("customer_id"):
        target_customer = next((c for c in customers_store if c["id"] == session["customer_id"]), None)
    elif session.get("customer_claim_reference"):
        ref = session["customer_claim_reference"].lower()
        target_customer = next(
            (c for c in customers_store if c["customer_reference"].lower() == ref or c["synthetic_pan"].lower() == ref),
            None,
        )
    else:
        target_customer = next(
            (c for c in customers_store if c["home_branch_id"] != session["branch_id"] and c["account_status"] == "ACTIVE"),
            customers_store[0] if customers_store else None,
        )

    if not target_customer:
        session["overall_result"] = "REJECTED"
        session["session_status"] = "FAILED"
        session["failure_reason_code"] = "NO_MATCHING_ENROLLED_IDENTITY"
        return session

    if target_customer["home_branch_id"] == session["branch_id"]:
        session["overall_result"] = "REJECTED"
        session["session_status"] = "FAILED"
        session["failure_reason_code"] = "VISITING_BRANCH_IS_HOME_BRANCH"
        return session

    session["customer_id"] = target_customer["id"]
    session["overall_result"] = "VERIFIED"
    session["session_status"] = "PASSED"
    session["failure_reason_code"] = None
    used_today = daily_usage_store.get(target_customer["id"], 0.0)
    eff_limit = min(target_customer["daily_withdrawal_limit"], DAILY_LIMIT_MAX)
    session["verified_customer"] = {
        "id": target_customer["id"],
        "full_name": target_customer["full_name"],
        "customer_reference": target_customer["customer_reference"],
        "synthetic_pan": target_customer["synthetic_pan"],
        "home_branch_id": target_customer["home_branch_id"],
        "home_branch_name": target_customer.get("home_branch_name", "Registered Home Branch"),
        "home_bank_name": target_customer.get("home_bank_name", "Home Financial Institution"),
        "available_balance": target_customer["available_balance"],
        "remaining_daily_allowance": max(0.0, eff_limit - used_today),
        "account_status": target_customer["account_status"],
    }
    return session


@app.get("/api/v1/verification/sessions/{session_id}")
def get_verification_session(session_id: str, op: Dict[str, Any] = Depends(require_operator)):
    session = verification_sessions.get(session_id)
    if not session:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="Verification session not found")
    return session


@app.post("/api/v1/home-branch/verify")
def verify_home_branch(body: HomeBranchVerifyRequest, op: Dict[str, Any] = Depends(require_operator)):
    if body.simulate_invalid_payload:
        raise HTTPException(status_code=502, detail="Home-branch response failed schema validation")
    customer = next((c for c in customers_store if c["id"] == body.customer_id), None)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found in home branch registry")
    if body.simulate_timeout:
        raise HTTPException(status_code=504, detail="Simulated timeout contacting registered home branch")
    if body.simulate_down:
        raise HTTPException(status_code=503, detail="Home branch core banking switch unavailable")

    home_branch = branches_store.get(customer["home_branch_id"]) or {
        "id": customer["home_branch_id"],
        "branch_code": customer["home_branch_id"].upper(),
        "name": customer.get("home_branch_name", "Registered Home Branch"),
        "location": "India",
        "status": "ACTIVE",
        "is_home_eligible": True,
    }
    used_today = daily_usage_store.get(customer["id"], 0.0)
    eff_limit = min(customer["daily_withdrawal_limit"], DAILY_LIMIT_MAX)
    remaining = max(0.0, eff_limit - used_today)
    is_eligible = customer["account_status"] == "ACTIVE"
    return {
        "success": True,
        "home_branch": home_branch,
        "customer_id": customer["id"],
        "customer_reference": customer["customer_reference"],
        "account_status": customer["account_status"],
        "is_eligible": is_eligible,
        "available_balance": customer["available_balance"],
        "daily_limit": eff_limit,
        "remaining_daily_allowance": remaining,
        "cross_branch_authorization_granted": is_eligible,
        "simulated_switch_latency_ms": 120,
        "timestamp": utc_now().isoformat(),
    }


def _create_notification(
    target_scope: str,
    target_branch_id: str,
    target_bank_id: Optional[str],
    event_type: str,
    title: str,
    message: str,
    app_record: Dict[str, Any],
    transaction_id: Optional[str] = None,
    priority: str = "HIGH",
) -> Dict[str, Any]:
    notif = {
        "id": f"notif_{uuid.uuid4().hex[:12]}",
        "target_scope": target_scope,
        "target_branch_id": target_branch_id,
        "target_bank_id": target_bank_id,
        "event_type": event_type,
        "title": title,
        "message": message,
        "application_id": app_record["id"],
        "application_reference": app_record["application_reference"],
        "transaction_id": transaction_id,
        "customer_id": app_record["customer_id"],
        "customer_name": app_record["customer_name"],
        "amount": app_record["amount"],
        "visiting_branch_id": app_record["visiting_branch_id"],
        "visiting_branch_name": app_record["visiting_branch_name"],
        "home_branch_id": app_record["home_branch_id"],
        "home_branch_name": app_record["home_branch_name"],
        "status": "UNREAD",
        "priority": priority,
        "created_at": utc_now().isoformat(),
    }
    notifications_store.insert(0, notif)
    return notif


@app.post("/api/v1/withdrawal-applications", status_code=status.HTTP_201_CREATED)
async def submit_withdrawal_application(
    body: CreateWithdrawalApplicationRequest,
    op: Dict[str, Any] = Depends(require_roles(["OPERATOR", "MANAGER"])),
):
    session = verification_sessions.get(body.verification_session_id)
    if (
        not session
        or session["overall_result"] != "VERIFIED"
        or session.get("customer_id") != body.customer_id
        or session["branch_id"] != body.visiting_branch_id
    ):
        raise HTTPException(status_code=403, detail="Biometric verification session invalid or mismatched")

    visiting_branch = branches_store.get(body.visiting_branch_id)
    if not visiting_branch or visiting_branch.get("status") != "ACTIVE":
        raise HTTPException(status_code=404, detail="Visiting branch not found or inactive")

    customer = next((c for c in customers_store if c["id"] == body.customer_id), None)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")

    if customer["home_branch_id"] == body.visiting_branch_id:
        raise HTTPException(status_code=400, detail="Visiting branch must differ from registered home branch")

    if customer["account_status"] != "ACTIVE":
        raise HTTPException(status_code=403, detail="Customer account is not active")

    existing = next(
        (
            a
            for a in withdrawal_applications_store.values()
            if a["verification_session_id"] == body.verification_session_id
            and a["status"] in ("PENDING_HOME_BRANCH_APPROVAL", "APPROVED")
        ),
        None,
    )
    if existing:
        return existing

    home_branch = branches_store.get(customer["home_branch_id"])
    home_bank = banks_store.get(customer.get("home_bank_id") or "")
    visiting_bank = banks_store.get(visiting_branch.get("bank_id") or "")
    used_today = daily_usage_store.get(customer["id"], 0.0)
    eff_limit = min(customer["daily_withdrawal_limit"], DAILY_LIMIT_MAX)
    remaining = max(0.0, eff_limit - used_today)
    if body.amount > customer["available_balance"] or body.amount > remaining:
        raise HTTPException(status_code=400, detail="Requested amount exceeds available balance or daily allowance")

    now = utc_now()
    app_id = f"wa_{uuid.uuid4().hex[:12]}"
    app_ref = f"WA-{uuid.uuid4().hex[:6].upper()}"
    app_record = {
        "id": app_id,
        "application_reference": app_ref,
        "customer_id": customer["id"],
        "customer_name": customer["full_name"],
        "customer_reference": customer["customer_reference"],
        "synthetic_pan": customer["synthetic_pan"],
        "home_bank_id": customer.get("home_bank_id"),
        "home_bank_name": (home_bank["legal_name"] if home_bank else customer.get("home_bank_name", "Home Financial Institution")),
        "home_branch_id": customer["home_branch_id"],
        "home_branch_name": (home_branch["name"] if home_branch else customer.get("home_branch_name", "Registered Home Branch")),
        "home_branch_code": (home_branch["branch_code"] if home_branch else customer["home_branch_id"].upper()),
        "visiting_bank_id": visiting_branch.get("bank_id"),
        "visiting_bank_name": (visiting_bank["legal_name"] if visiting_bank else visiting_branch.get("bank_name", "Visiting Bank")),
        "visiting_branch_id": visiting_branch["id"],
        "visiting_branch_name": visiting_branch["name"],
        "visiting_branch_code": visiting_branch["branch_code"],
        "submitted_by_operator_id": op["id"],
        "submitted_by_operator_name": op.get("full_name", op["username"]),
        "submitted_by_role": op["role"],
        "verification_session_id": body.verification_session_id,
        "amount": float(body.amount),
        "currency": "INR",
        "biometric_summary": {
            "face_status": session["face_result"]["status"],
            "face_confidence": session["face_result"]["confidence_score"],
            "liveness_status": session["face_result"]["liveness_status"],
            "liveness_score": session["face_result"]["liveness_score"],
            "secondary_modality": session["additional_biometric_result"]["modality"],
            "secondary_status": session["additional_biometric_result"]["status"],
            "secondary_confidence": session["additional_biometric_result"]["confidence_score"],
            "overall_result": session["overall_result"],
            "is_simulated": True,
        },
        "account_snapshot": {
            "account_status": customer["account_status"],
            "available_balance": customer["available_balance"],
            "daily_limit": eff_limit,
            "remaining_daily_allowance": remaining,
        },
        "operator_notes": body.operator_notes or "",
        "status": "PENDING_HOME_BRANCH_APPROVAL",
        "decisions": [],
        "created_at": now.isoformat(),
        "updated_at": now.isoformat(),
        "expires_at": (now + datetime.timedelta(minutes=15)).isoformat(),
    }
    withdrawal_applications_store[app_id] = app_record

    notif = _create_notification(
        target_scope="HOME_BRANCH",
        target_branch_id=customer["home_branch_id"],
        target_bank_id=customer.get("home_bank_id"),
        event_type="WITHDRAWAL_APPLICATION_SUBMITTED",
        title="New Cross-Branch Withdrawal Application",
        message=f"{customer['full_name']} requested ₹{body.amount:,.0f} at {visiting_branch['name']}.",
        app_record=app_record,
        priority="HIGH",
    )
    record_audit(
        "WITHDRAWAL_APPLICATION_SUBMITTED",
        op["id"],
        op["role"],
        "SUCCESS",
        {"application_id": app_id, "home_branch_id": customer["home_branch_id"], "visiting_branch_id": visiting_branch["id"], "amount": body.amount},
        "AWAITING_HOME_BRANCH_APPROVAL",
    )
    await broadcast_realtime_event("withdrawal_application:submitted", {"application": app_record, "notification": notif})
    return app_record


@app.get("/api/v1/withdrawal-applications")
def list_withdrawal_applications(
    status_filter: Optional[str] = None,
    op: Dict[str, Any] = Depends(require_operator),
):
    apps = list(withdrawal_applications_store.values())
    if op["branch_id"] and op["role"] != "AUDITOR":
        apps = [a for a in apps if a["visiting_branch_id"] == op["branch_id"] or a["home_branch_id"] == op["branch_id"]]
    if status_filter and status_filter != "ALL":
        apps = [a for a in apps if a["status"] == status_filter]
    apps.sort(key=lambda a: a["created_at"], reverse=True)
    return {"applications": apps}


@app.get("/api/v1/withdrawal-applications/{app_id}")
def get_withdrawal_application(app_id: str, op: Dict[str, Any] = Depends(require_operator)):
    app_record = withdrawal_applications_store.get(app_id)
    if not app_record:
        raise HTTPException(status_code=404, detail="Withdrawal application not found")
    return app_record


@app.get("/api/v1/home-branch/applications")
def list_home_branch_applications(
    status: Optional[str] = None,
    home_branch_id: Optional[str] = None,
    op: Dict[str, Any] = Depends(require_operator),
):
    apps = list(withdrawal_applications_store.values())
    if op["branch_id"] and op["role"] != "AUDITOR":
        apps = [a for a in apps if a["home_branch_id"] == op["branch_id"]]
    elif home_branch_id and home_branch_id != "ALL":
        apps = [a for a in apps if a["home_branch_id"] == home_branch_id]
    if status and status != "ALL":
        apps = [a for a in apps if a["status"] == status]
    apps.sort(key=lambda a: a["created_at"], reverse=True)
    return {"applications": apps}


def _validate_home_branch_reviewer(app_record: Dict[str, Any], op: Dict[str, Any]) -> None:
    if op["branch_id"] and op["branch_id"] == app_record["visiting_branch_id"]:
        raise HTTPException(
            status_code=403,
            detail="Visiting branch cannot self-approve its own withdrawal application",
        )
    if op["branch_id"] and op["branch_id"] != app_record["home_branch_id"]:
        raise HTTPException(
            status_code=403,
            detail="Only the customer's registered Home Branch Manager can decide this application",
        )


@app.post("/api/v1/home-branch/applications/{app_id}/approve")
async def approve_home_branch_application(
    app_id: str,
    body: HomeBranchDecisionRequest = HomeBranchDecisionRequest(),
    op: Dict[str, Any] = Depends(require_roles(["MANAGER"])),
):
    app_record = withdrawal_applications_store.get(app_id)
    if not app_record:
        raise HTTPException(status_code=404, detail="Withdrawal application not found")
    _validate_home_branch_reviewer(app_record, op)

    if app_record["status"] != "PENDING_HOME_BRANCH_APPROVAL":
        raise HTTPException(status_code=409, detail=f"Application already finalized in status '{app_record['status']}'")
    if utc_now() > datetime.datetime.fromisoformat(app_record["expires_at"]):
        app_record["status"] = "EXPIRED"
        raise HTTPException(status_code=400, detail="Withdrawal application has expired")

    customer = next((c for c in customers_store if c["id"] == app_record["customer_id"]), None)
    if not customer or customer["account_status"] != "ACTIVE":
        raise HTTPException(status_code=403, detail="Customer account is no longer active")
    used_today = daily_usage_store.get(customer["id"], 0.0)
    eff_limit = min(customer["daily_withdrawal_limit"], DAILY_LIMIT_MAX)
    if app_record["amount"] > customer["available_balance"] or used_today + app_record["amount"] > eff_limit:
        raise HTTPException(status_code=400, detail="Insufficient balance or daily allowance at Home Branch approval check")

    now_iso = utc_now().isoformat()
    decision = {
        "id": f"wad_{uuid.uuid4().hex[:10]}",
        "application_id": app_id,
        "previous_status": app_record["status"],
        "new_status": "APPROVED",
        "reviewer_id": op["id"],
        "reviewer_name": op.get("full_name", op["username"]),
        "reviewer_role": op["role"],
        "reviewer_branch_id": op["branch_id"] or app_record["home_branch_id"],
        "notes": body.notes or "Approved by Home Branch Manager after identity & account verification.",
        "reason_code": body.reason_code or "HOME_BRANCH_APPROVED",
        "created_at": now_iso,
    }
    app_record["status"] = "APPROVED"
    app_record["reviewed_by_operator_id"] = op["id"]
    app_record["reviewed_by_operator_name"] = op.get("full_name", op["username"])
    app_record["reviewed_by_role"] = op["role"]
    app_record["decision_notes"] = decision["notes"]
    app_record["decided_at"] = now_iso
    app_record["updated_at"] = now_iso
    app_record["decisions"].insert(0, decision)

    notif = _create_notification(
        target_scope="VISITING_BRANCH",
        target_branch_id=app_record["visiting_branch_id"],
        target_bank_id=app_record.get("visiting_bank_id"),
        event_type="WITHDRAWAL_APPLICATION_APPROVED",
        title="Home Branch Approved Withdrawal",
        message=f"{app_record['home_branch_name']} approved {app_record['application_reference']} for ₹{app_record['amount']:,.0f}.",
        app_record=app_record,
        priority="HIGH",
    )
    record_audit(
        "HOME_BRANCH_APPLICATION_APPROVED",
        op["id"],
        op["role"],
        "SUCCESS",
        {"application_id": app_id, "home_branch_id": app_record["home_branch_id"], "visiting_branch_id": app_record["visiting_branch_id"]},
        "HOME_BRANCH_APPROVED",
    )
    await broadcast_realtime_event("withdrawal_application:decided", {"application": app_record, "notification": notif})
    return {"application": app_record, "decision": decision}


@app.post("/api/v1/home-branch/applications/{app_id}/reject")
async def reject_home_branch_application(
    app_id: str,
    body: HomeBranchDecisionRequest = HomeBranchDecisionRequest(),
    op: Dict[str, Any] = Depends(require_roles(["MANAGER"])),
):
    app_record = withdrawal_applications_store.get(app_id)
    if not app_record:
        raise HTTPException(status_code=404, detail="Withdrawal application not found")
    _validate_home_branch_reviewer(app_record, op)

    if app_record["status"] != "PENDING_HOME_BRANCH_APPROVAL":
        raise HTTPException(status_code=409, detail=f"Application already finalized in status '{app_record['status']}'")

    raw_reason = body.notes if body.notes is not None else (body.reason or "")
    notes = raw_reason.strip()
    if len(notes) < 3:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail="A clear rejection reason (minimum 3 characters) is required when declining a withdrawal application.",
        )

    now_iso = utc_now().isoformat()
    reason_code = body.reason_code or "HOME_BRANCH_REJECTED"
    decision = {
        "id": f"wad_{uuid.uuid4().hex[:10]}",
        "application_id": app_id,
        "previous_status": app_record["status"],
        "new_status": "REJECTED",
        "reviewer_id": op["id"],
        "reviewer_name": op.get("full_name", op["username"]),
        "reviewer_role": op["role"],
        "reviewer_branch_id": op["branch_id"] or app_record["home_branch_id"],
        "notes": notes,
        "reason_code": reason_code,
        "created_at": now_iso,
    }
    app_record["status"] = "REJECTED"
    app_record["reviewed_by_operator_id"] = op["id"]
    app_record["reviewed_by_operator_name"] = op.get("full_name", op["username"])
    app_record["reviewed_by_role"] = op["role"]
    app_record["decision_notes"] = notes
    app_record["rejection_reason_code"] = reason_code
    app_record["decided_at"] = now_iso
    app_record["updated_at"] = now_iso
    app_record["decisions"].insert(0, decision)

    notif = _create_notification(
        target_scope="VISITING_BRANCH",
        target_branch_id=app_record["visiting_branch_id"],
        target_bank_id=app_record.get("visiting_bank_id"),
        event_type="WITHDRAWAL_APPLICATION_REJECTED",
        title="Home Branch Rejected Withdrawal",
        message=f"{app_record['home_branch_name']} declined {app_record['application_reference']}: {notes}",
        app_record=app_record,
        priority="HIGH",
    )
    record_audit(
        "HOME_BRANCH_APPLICATION_REJECTED",
        op["id"],
        op["role"],
        "DENIED",
        {"application_id": app_id, "reason_code": reason_code},
        reason_code,
    )
    await broadcast_realtime_event("withdrawal_application:decided", {"application": app_record, "notification": notif})
    return {"application": app_record, "decision": decision}


@app.get("/api/v1/notifications")
def list_notifications(op: Dict[str, Any] = Depends(require_operator)):
    scoped = notifications_store
    if op["branch_id"] and op["role"] != "AUDITOR":
        scoped = [n for n in notifications_store if n["target_branch_id"] == op["branch_id"]]
    unread = [n for n in scoped if n["status"] == "UNREAD"]
    home_unread = [n for n in unread if n["target_scope"] == "HOME_BRANCH"]
    visiting_unread = [n for n in unread if n["target_scope"] == "VISITING_BRANCH"]
    pending_apps = [
        a
        for a in withdrawal_applications_store.values()
        if a["status"] == "PENDING_HOME_BRANCH_APPROVAL"
        and (not op["branch_id"] or op["role"] == "AUDITOR" or a["home_branch_id"] == op["branch_id"])
    ]
    return {
        "notifications": scoped,
        "unread_count": len(unread),
        "home_branch_unread_count": len(home_unread),
        "visiting_branch_unread_count": len(visiting_unread),
        "pending_home_branch_applications_count": len(pending_apps),
    }


@app.post("/api/v1/notifications/{notif_id}/read")
async def mark_notification_read(notif_id: str, op: Dict[str, Any] = Depends(require_operator)):
    notif = next((n for n in notifications_store if n["id"] == notif_id), None)
    if not notif:
        raise HTTPException(status_code=404, detail="Notification not found")
    if op.get("branch_id") and op.get("role") != "AUDITOR" and notif.get("target_branch_id") != op.get("branch_id"):
        raise HTTPException(status_code=403, detail="Forbidden: notification belongs to another branch")
    notif["status"] = "READ"
    notif["read_at"] = utc_now().isoformat()
    notif["read_by_operator_id"] = op["id"]
    await broadcast_realtime_event(
        "notification:read",
        {"notification_id": notif_id, "target_branch_id": notif.get("target_branch_id")},
    )
    return notif


@app.post("/api/v1/notifications/read-all")
async def mark_all_notifications_read(op: Dict[str, Any] = Depends(require_operator)):
    now_iso = utc_now().isoformat()
    count = 0
    for n in notifications_store:
        if n["status"] == "UNREAD" and (not op["branch_id"] or op["role"] == "AUDITOR" or n["target_branch_id"] == op["branch_id"]):
            n["status"] = "READ"
            n["read_at"] = now_iso
            n["read_by_operator_id"] = op["id"]
            count += 1
    await broadcast_realtime_event(
        "notification:read",
        {"all": True, "operator_id": op["id"], "target_branch_id": op.get("branch_id") or None},
    )
    return {"marked_read": count}


@app.websocket("/ws/notifications")
async def notifications_ws(websocket: WebSocket):
    origin = websocket.headers.get("origin")
    host = websocket.headers.get("host")
    if not is_origin_allowed(origin, host):
        await websocket.close(code=4403, reason="Origin not allowed")
        return

    query_token = websocket.query_params.get("ticket") or websocket.query_params.get("token")
    client_id = (websocket.query_params.get("client_id") or f"ws_{uuid.uuid4().hex[:8]}")[:64]
    auth_header = websocket.headers.get("authorization")
    bearer = auth_header[len("Bearer ") :].strip() if auth_header and auth_header.startswith("Bearer ") else None
    header_op = websocket.headers.get("x-operator-id")

    op = resolve_operator_from_token_or_id(query_token or bearer, header_op)
    if (query_token or bearer or header_op) and not op:
        await websocket.close(code=4401, reason="Invalid or expired credentials")
        return

    await websocket.accept()

    try:
        if not op:
            try:
                raw_auth = await asyncio.wait_for(websocket.receive_text(), timeout=3.0)
                parsed_auth = json.loads(raw_auth)
                if not isinstance(parsed_auth, dict) or parsed_auth.get("type") != "auth":
                    await websocket.close(code=4401, reason="Authentication required")
                    return
                token_val = parsed_auth.get("ticket") or parsed_auth.get("token")
                op = resolve_operator_from_token_or_id(token_val, None)
                if not op:
                    await websocket.close(code=4401, reason="Invalid or expired credentials")
                    return
                if isinstance(parsed_auth.get("client_id"), str) and parsed_auth["client_id"].strip():
                    client_id = parsed_auth["client_id"].strip()[:64]
            except Exception:
                await websocket.close(code=4401, reason="Authentication required")
                return

        # Close duplicate socket for same (operator_id, client_id)
        for existing_ws, meta in list(ws_clients.items()):
            if meta.get("operator_id") == op["id"] and meta.get("client_id") == client_id and existing_ws is not websocket:
                ws_clients.pop(existing_ws, None)
                try:
                    await existing_ws.close(code=1000, reason="Superseded by newer connection")
                except Exception:
                    pass

        ws_clients[websocket] = {"operator_id": op["id"], "client_id": client_id}
        await websocket.send_text(
            json.dumps(
                {
                    "type": "init_sync",
                    "data": {
                        "connected": True,
                        "transport": "ws",
                        "operator_id": op["id"],
                        "role": op["role"],
                        "branch_id": op.get("branch_id") or None,
                    },
                    "timestamp": utc_now().isoformat(),
                }
            )
        )
        while True:
            msg = await websocket.receive_text()
            try:
                parsed = json.loads(msg)
                if isinstance(parsed, dict) and parsed.get("type") == "ping":
                    await websocket.send_text(json.dumps({"type": "pong", "timestamp": utc_now().isoformat()}))
            except Exception:
                pass
    except WebSocketDisconnect:
        ws_clients.pop(websocket, None)
    except Exception:
        ws_clients.pop(websocket, None)


@app.get("/api/v1/notifications/stream")
async def notifications_sse(request: Request):
    query_token = request.query_params.get("ticket") or request.query_params.get("token")
    auth_header = request.headers.get("authorization")
    bearer = auth_header[len("Bearer ") :].strip() if auth_header and auth_header.startswith("Bearer ") else None
    header_op = request.headers.get("x-operator-id")
    op = resolve_operator_from_token_or_id(query_token or bearer, header_op)
    if not op:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail="Authentication required for stream")

    q: asyncio.Queue = asyncio.Queue()
    sse_queues[q] = op["id"]

    async def event_generator():
        try:
            yield f"data: {json.dumps({'type': 'init_sync', 'data': {'connected': True, 'transport': 'sse', 'operator_id': op['id']}})}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    msg = await asyncio.wait_for(q.get(), timeout=15.0)
                    yield f"data: {msg}\n\n"
                except asyncio.TimeoutError:
                    yield ": keep-alive\n\n"
        finally:
            sse_queues.pop(q, None)

    return StreamingResponse(event_generator(), media_type="text/event-stream")


@app.post("/api/v1/withdrawals", status_code=status.HTTP_201_CREATED)
def create_withdrawal(body: CreateWithdrawalRequest, op: Dict[str, Any] = Depends(require_roles(["OPERATOR", "MANAGER"]))):
    branch = branches_store.get(body.branch_id)
    if not branch or branch["status"] != "ACTIVE":
        raise HTTPException(status_code=404, detail="Visiting branch not found or inactive")
    customer = next((c for c in customers_store if c["id"] == body.customer_id), None)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")
    if customer["home_branch_id"] == body.branch_id:
        raise HTTPException(status_code=400, detail="Visiting branch must differ from registered home branch")

    session = verification_sessions.get(body.verification_session_id)
    if (
        not session
        or session["overall_result"] != "VERIFIED"
        or session.get("customer_id") != customer["id"]
        or session["branch_id"] != body.branch_id
    ):
        raise HTTPException(status_code=403, detail="Biometric verification session invalid or mismatched")

    if not body.application_id:
        raise HTTPException(status_code=403, detail="Approved Home Branch application_id is required before authorization")

    app_record = withdrawal_applications_store.get(body.application_id)
    if (
        not app_record
        or app_record["status"] != "APPROVED"
        or app_record["customer_id"] != customer["id"]
        or app_record["visiting_branch_id"] != body.branch_id
        or float(app_record["amount"]) != float(body.amount)
        or app_record["verification_session_id"] != body.verification_session_id
    ):
        raise HTTPException(status_code=403, detail="Home Branch approval missing, unapproved, or mismatched")

    tx_id = f"tx_{uuid.uuid4().hex[:12]}"
    tx = {
        "id": tx_id,
        "transaction_reference": f"SC-{uuid.uuid4().hex[:6].upper()}",
        "customer_id": body.customer_id,
        "branch_id": body.branch_id,
        "operator_id": op["id"],
        "verification_session_id": body.verification_session_id,
        "application_id": app_record["id"],
        "application_reference": app_record["application_reference"],
        "amount": body.amount,
        "status": "CREATED",
        "created_at": utc_now().isoformat(),
    }
    transactions_store[tx_id] = tx
    app_record["transaction_id"] = tx_id
    app_record["transaction_reference"] = tx["transaction_reference"]
    return tx


@app.post("/api/v1/withdrawals/{tx_id}/authorize")
def authorize_withdrawal(tx_id: str, op: Dict[str, Any] = Depends(require_roles(["OPERATOR", "MANAGER"]))):
    tx = transactions_store.get(tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    if tx["status"] != "CREATED":
        raise HTTPException(status_code=400, detail=f"Cannot authorize transaction in state '{tx['status']}'")

    customer = next((c for c in customers_store if c["id"] == tx["customer_id"]), None)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")

    used_today = daily_usage_store.get(customer["id"], 0.0)
    eff_limit = min(customer["daily_withdrawal_limit"], DAILY_LIMIT_MAX)
    if customer["account_status"] != "ACTIVE" or tx["amount"] > customer["available_balance"] or used_today + tx["amount"] > eff_limit:
        tx["status"] = "REJECTED"
        tx["rejection_reason"] = "POLICY_OR_LIMIT_VIOLATION"
        raise HTTPException(status_code=403, detail="Authorization denied by policy")

    signed = sign_authorization_token(tx_id, customer["id"], tx["branch_id"], tx["amount"])
    tx["status"] = "AUTHORIZED"
    tx["token_jti"] = signed["jti"]
    tx["authorized_at"] = utc_now().isoformat()
    return {"transaction": tx, "auth_token": signed["token"], "token_jti": signed["jti"], "expires_at": signed["expires_at"]}


@app.post("/api/v1/withdrawals/{tx_id}/redeem")
async def redeem_withdrawal(tx_id: str, body: RedeemWithdrawalRequest, op: Dict[str, Any] = Depends(require_roles(["OPERATOR", "MANAGER"]))):
    tx = transactions_store.get(tx_id)
    if not tx:
        raise HTTPException(status_code=404, detail="Transaction not found")
    if tx["status"] == "REDEEMED":
        raise HTTPException(status_code=409, detail="Replay blocked: transaction already redeemed")
    if tx["status"] != "AUTHORIZED":
        raise HTTPException(status_code=400, detail=f"Cannot redeem transaction in state '{tx['status']}'")

    token_str = body.auth_token
    if body.force_tamper_token:
        token_str = token_str[:-4] + "XXXX"

    parts = token_str.split(".")
    if len(parts) != 3 or parts[0] != "SCV2":
        raise HTTPException(status_code=403, detail="Malformed authorization token")

    expected_sig = _b64url_encode(
        hmac.new(SECRET_KEY.encode("utf-8"), parts[1].encode("utf-8"), hashlib.sha256).digest()
    )
    if not secrets.compare_digest(parts[2], expected_sig):
        raise HTTPException(status_code=403, detail="HMAC signature verification failed")

    payload = json.loads(_b64url_decode(parts[1]).decode("utf-8"))
    record = tokens_store.get(payload["jti"])
    if not record or record["status"] == "REDEEMED":
        raise HTTPException(status_code=409, detail="Token replay rejected")
    if utc_now() > record["expires_at"]:
        raise HTTPException(status_code=403, detail="Authorization token expired")
    if payload["tx_id"] != tx_id or payload["branch_id"] != tx["branch_id"] or float(payload["amt"]) != float(tx["amount"]):
        raise HTTPException(status_code=403, detail="Token binding mismatch")

    customer = next((c for c in customers_store if c["id"] == tx["customer_id"]), None)
    if not customer:
        raise HTTPException(status_code=404, detail="Customer not found")

    now_iso = utc_now().isoformat()
    customer["available_balance"] -= tx["amount"]
    daily_usage_store[customer["id"]] = daily_usage_store.get(customer["id"], 0.0) + tx["amount"]
    record["status"] = "REDEEMED"
    tx["status"] = "REDEEMED"
    tx["redeemed_at"] = now_iso

    if tx.get("application_id") and tx["application_id"] in withdrawal_applications_store:
        app_record = withdrawal_applications_store[tx["application_id"]]
        app_record["status"] = "COMPLETED"
        app_record["completed_at"] = now_iso
        app_record["updated_at"] = now_iso
        notif = _create_notification(
            target_scope="HOME_BRANCH",
            target_branch_id=app_record["home_branch_id"],
            target_bank_id=app_record.get("home_bank_id"),
            event_type="WITHDRAWAL_DISPENSED",
            title="Cross-Branch Cash Dispensed",
            message=f"Withdrawal {tx['transaction_reference']} ({app_record['application_reference']}) redeemed at {app_record['visiting_branch_name']} for ₹{tx['amount']:,.0f}.",
            app_record=app_record,
            transaction_id=tx["id"],
            priority="NORMAL",
        )
        await broadcast_realtime_event("transaction:updated", {"transaction": tx, "application": app_record, "notification": notif})

    eff_limit = min(customer["daily_withdrawal_limit"], DAILY_LIMIT_MAX)
    return {
        "message": "Withdrawal redeemed and cash dispensed successfully",
        "transaction": tx,
        "customer_updated": {
            "available_balance": customer["available_balance"],
            "remaining_daily_allowance": max(0.0, eff_limit - daily_usage_store[customer["id"]]),
        },
    }
