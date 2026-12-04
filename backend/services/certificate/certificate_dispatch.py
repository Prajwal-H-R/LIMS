"""Dispatch-batch ownership rules for certificates.

One inward can be split into N dispatch batches, each targeting one destination
customer/branch (see ``backend.models.dispatch_batch``). A certificate belongs to the
batch of its equipment, so it travels to that branch instead of back to the customer
that originally sent the inward.

WHICH BATCH OWNS A CERTIFICATE IS NOT A USER CHOICE.
It is derived, in this order:

1. the ACTIVE ``dispatch_batch_items`` row for ``certificate.inward_eqp_id``
   (at most one exists, guarded by the partial unique index
   ``uq_dispatch_batch_items_active_eqp``) - the same mapping the WCC and the Final
   Inspection Report already use;
2. ``certificate.dispatch_id`` - a denormalised snapshot of that mapping, written
   when the certificate is generated so reports and history stay stable;
3. ``NULL`` - the equipment was never batched, so the certificate keeps going to the
   ORIGIN customer of the inward (pre-release behaviour).

Nothing in the UI can re-point a certificate at another batch: the engineer edits the
printed customer name/address only. That is deliberate - an accidental re-point would
send a certificate to a different branch than the WCC and the Final Inspection Report
of the same tools.

Portal visibility (mirrors the Final Inspection report):

* a branch sees ONLY the certificates of the batches dispatched to it;
* the company that sent the inward out sees ALL certificates of that inward and may
  download all of them, with the ones dispatched to it highlighted.
"""

from typing import Any, Dict, List, Optional, Tuple

from sqlalchemy import case, null, or_, select
from sqlalchemy.orm import Session

from backend.models.certificate.certificate import HTWCertificate
from backend.models.dispatch_batch import DispatchBatch, DispatchBatchItem
from backend.models.inward import Inward
from backend.services.dispatch_batch_service import get_company_customer_ids

# The company that sent the inward out may see (and download) every certificate of
# that inward, with its own highlighted. Set to "own" to restrict it to its own
# batches as well.
ORIGIN_SEES_ALL_ENV_VAR = "CERTIFICATE_ORIGIN_SEES_ALL"


# --------------------------------------------------------------------------- #
# OWNERSHIP RESOLUTION                                                         #
# --------------------------------------------------------------------------- #

def active_batch_item_for_equipment(
    db: Session, inward_eqp_id: Optional[int]
) -> Optional[DispatchBatchItem]:
    """Return the single ACTIVE dispatch_batch_items row for an equipment."""
    if not inward_eqp_id:
        return None
    return (
        db.query(DispatchBatchItem)
        .join(DispatchBatch, DispatchBatch.dispatch_id == DispatchBatchItem.dispatch_id)
        .filter(
            DispatchBatchItem.inward_eqp_id == inward_eqp_id,
            DispatchBatchItem.is_active.is_(True),
            DispatchBatch.status != "CANCELLED",
        )
        .order_by(DispatchBatchItem.id.desc())
        .first()
    )


def resolve_dispatch_id(db: Session, inward_eqp_id: Optional[int]) -> Optional[int]:
    """The batch that owns an equipment - the only source of truth.

    Used when generating a certificate, so the certificate can never be mapped to a
    different branch than the WCC / Final Inspection Report of the same tool.
    """
    item = active_batch_item_for_equipment(db, inward_eqp_id)
    return int(item.dispatch_id) if item else None


def effective_dispatch_id_for_certificate(
    db: Session, certificate: HTWCertificate
) -> Optional[int]:
    """Resolve the batch that owns ``certificate`` (Python side).

    The live batch item wins over the stored snapshot: if a batch is cancelled the
    certificate falls back to the origin customer immediately, with no data fix-up.
    """
    item = active_batch_item_for_equipment(db, getattr(certificate, "inward_eqp_id", None))
    if item:
        return int(item.dispatch_id)
    return int(certificate.dispatch_id) if getattr(certificate, "dispatch_id", None) else None


# Sentinel: "the caller did not say whether there is a certificate row".
_NO_STORED = object()


def _eqp_id_col(eqp_id):
    """The column identifying the equipment, defaulting to the certificate's."""
    return HTWCertificate.inward_eqp_id if eqp_id is None else eqp_id


def _stored_dispatch_col(stored_dispatch_id):
    """The snapshot column, or None when the query has no certificate row."""
    if stored_dispatch_id is _NO_STORED:
        return HTWCertificate.dispatch_id
    return stored_dispatch_id


def effective_dispatch_id_expr(eqp_id=None, stored_dispatch_id=_NO_STORED):
    """SQL expression mirroring :func:`effective_dispatch_id_for_certificate`.

    Resolving in the database keeps the customer portal a single round trip and
    pagination-safe.

    ``eqp_id`` is the column that identifies the equipment and ``stored_dispatch_id``
    the snapshot column. Both default to the certificate's, which is right for every
    query that selects ``HTWCertificate``.

    The queries over the MANUALLY UPLOADED certificates have no certificate row at
    all - they select ExternalUpload / InwardEquipment / Inward. Those must pass
    ``eqp_id=InwardEquipment.inward_eqp_id`` and ``stored_dispatch_id=None``.

    This is not a style choice. Referencing ``certificate`` inside the subquery when
    the outer query has no ``certificate`` table makes SQLAlchemy put it in the
    subquery's own FROM, turning it into a cross join (``FROM dispatch_batches,
    certificate``). PostgreSQL then raises CardinalityViolation. SQLite silently
    returns the first row instead, so the bug only shows up in production.
    """
    eqp_col = _eqp_id_col(eqp_id)
    stored_col = _stored_dispatch_col(stored_dispatch_id)

    live_batch = (
        select(DispatchBatchItem.dispatch_id)
        .join(DispatchBatch, DispatchBatch.dispatch_id == DispatchBatchItem.dispatch_id)
        .where(
            DispatchBatchItem.inward_eqp_id == eqp_col,
            DispatchBatchItem.is_active.is_(True),
            DispatchBatch.status != "CANCELLED",
        )
        .order_by(DispatchBatchItem.id.desc())
        .limit(1)
        .correlate(eqp_col.table)
        .scalar_subquery()
    )
    if stored_col is None:
        # No certificate row: there is no snapshot to fall back to.
        return case((live_batch.isnot(None), live_batch), else_=null())
    return case(
        (live_batch.isnot(None), live_batch),
        else_=stored_col,
    )


def dispatched_to_expr(eqp_id=None, stored_dispatch_id=_NO_STORED):
    """Scalar subquery: destination customer of the owning batch.

    See :func:`effective_dispatch_id_expr` for why ``eqp_id`` / ``stored_dispatch_id``
    must be supplied by the manually-uploaded-certificate queries.
    """
    # Correlate to the SAME table that supplies the equipment id. Without this the
    # subquery has no outer reference to bind to, so SQLAlchemy pulls `certificate`
    # into its own FROM and the lookup becomes a cross join.
    return (
        select(DispatchBatch.dispatched_to_customer_id)
        .where(
            DispatchBatch.dispatch_id
            == effective_dispatch_id_expr(eqp_id, stored_dispatch_id)
        )
        .correlate(_eqp_id_col(eqp_id).table)
        .scalar_subquery()
    )


# --------------------------------------------------------------------------- #
# ORIGIN ("MAIN COMPANY") DETECTION                                            #
# --------------------------------------------------------------------------- #

def get_origin_customer_id(db: Session, inward_id: Optional[int]) -> Optional[int]:
    """The customer that SENT the inward out."""
    if not inward_id:
        return None
    origin = db.scalar(select(Inward.customer_id).where(Inward.inward_id == inward_id))
    return int(origin) if origin else None


def is_origin_company(db: Session, inward_id: Optional[int], customer_id: int) -> bool:
    """True when ``customer_id`` is (a branch of) the company that sent the inward.

    Company-wide, because a group such as Amazon keeps one branch per city and the
    inward is raised by exactly one of them.
    """
    origin = get_origin_customer_id(db, inward_id)
    if not origin:
        return False
    return customer_id in (get_company_customer_ids(db, origin) or [origin])


def _origin_sees_all() -> bool:
    import os

    return (os.getenv(ORIGIN_SEES_ALL_ENV_VAR) or "true").strip().lower() not in (
        "0",
        "false",
        "no",
        "off",
    )


# --------------------------------------------------------------------------- #
# PORTAL VISIBILITY                                                            #
# --------------------------------------------------------------------------- #

def certificate_is_own_condition(
    db: Session, customer_id: int, eqp_id=None, stored_dispatch_id=_NO_STORED
):
    """SQL condition: this certificate was dispatched TO ``customer_id``.

    Drives the "Dispatched to you" highlight. Exact branch match - a certificate sent
    to Amazon Bangalore is not "own" for Amazon Chennai.
    """
    dest = dispatched_to_expr(eqp_id, stored_dispatch_id)
    return or_(
        dest == customer_id,
        dest.is_(None) & (Inward.customer_id == customer_id),
    )


def certificate_visibility_condition(
    db: Session, customer_id: int, eqp_id=None, stored_dispatch_id=_NO_STORED
):
    """SQL condition: which certificates may ``customer_id`` see at all.

    * the branch that SENT the inward out -> every certificate of that inward,
      downloadable, with its own highlighted;
    * any other branch -> only the certificates dispatched to it.

    The origin test is an exact branch match (``inward.customer_id``), because an
    inward is raised by one specific branch, not by the company as a whole.
    """
    own = certificate_is_own_condition(db, customer_id, eqp_id, stored_dispatch_id)
    if not _origin_sees_all():
        return own
    return or_(
        own,
        Inward.customer_id == customer_id,
    )


def _company_ids_for(db: Session, customer_id: int) -> List[int]:
    """Branch ids sharing this customer's company name (for the origin test)."""
    from backend.models.customers import Customer
    from sqlalchemy import func

    company = db.scalar(
        select(Customer.customer_details).where(Customer.customer_id == customer_id)
    )
    if not company or not company.strip():
        return [customer_id]
    ids = [
        row[0]
        for row in db.query(Customer.customer_id).filter(
            func.lower(func.trim(Customer.customer_details)) == company.strip().lower()
        )
    ]
    return ids or [customer_id]


def certificate_foreign_condition(
    db: Session, customer_id: int, eqp_id=None, stored_dispatch_id=_NO_STORED
):
    """SQL condition for rows to show WITHOUT the "dispatched to you" highlight.

    Only ever non-empty for the company that sent the inward out: those are the
    certificates of its tools that went on to a sibling branch. They stay fully
    viewable and downloadable.
    """
    return (
        ~certificate_is_own_condition(db, customer_id, eqp_id, stored_dispatch_id)
        & (Inward.customer_id == customer_id)
    )


def assert_customer_certificate_access(
    db: Session, certificate: HTWCertificate, customer_id: int
) -> bool:
    """Gate download/preview for a customer user.

    Returns ``True`` when the caller may download the certificate. A branch gets its
    own batches' certificates; the company that sent the inward out gets all of that
    inward's certificates. Anything else is a 404, the same status as a genuinely
    missing certificate, so the endpoint does not leak which ids exist.
    """
    from fastapi import HTTPException

    eff = effective_dispatch_id_for_certificate(db, certificate)

    if eff is not None:
        dest = db.scalar(
            select(DispatchBatch.dispatched_to_customer_id).where(
                DispatchBatch.dispatch_id == eff
            )
        )
        if dest == customer_id:
            return True
    elif get_origin_customer_id(db, certificate.inward_id) == customer_id:
        return True

    # Not dispatched to this branch: still downloadable for the branch that sent the
    # inward out. Exact match, so a sibling branch does not inherit that right -
    # this must agree with certificate_visibility_condition().
    if get_origin_customer_id(db, certificate.inward_id) == customer_id:
        return True

    raise HTTPException(status_code=404, detail="Certificate not found")


# --------------------------------------------------------------------------- #
# BATCH LABELS (read-only, for the engineer UI)                                #
# --------------------------------------------------------------------------- #

def describe_batch_for_equipment(
    db: Session, inward_id: int, inward_eqp_id: Optional[int] = None
) -> Dict[str, Any]:
    """The batch an equipment is mapped to - shown read-only on the certificate screen.

    The engineer can see where the certificate will go but cannot change it: the
    mapping is the same one the WCC and the Final Inspection Report use.
    """
    from backend.models.customers import Customer

    item = active_batch_item_for_equipment(db, inward_eqp_id) if inward_eqp_id else None
    if item is None:
        return {
            "inward_id": inward_id,
            "inward_eqp_id": inward_eqp_id,
            "dispatch_id": None,
            "batch_no": None,
            "destination_customer_id": None,
            "destination_customer_name": None,
            "destination_location": None,
            "dispatched_to_label": None,
            "locked": False,
        }

    batch = db.query(DispatchBatch).filter(
        DispatchBatch.dispatch_id == item.dispatch_id
    ).first()
    dest = (
        db.query(Customer).filter(Customer.customer_id == batch.dispatched_to_customer_id).first()
        if batch
        else None
    )
    name = (getattr(dest, "customer_details", None) or "").strip() if dest else ""
    location = (getattr(dest, "location_name", None) or "").strip() if dest else ""
    return {
        "inward_id": inward_id,
        "inward_eqp_id": inward_eqp_id,
        "dispatch_id": item.dispatch_id,
        "batch_no": batch.batch_no if batch else None,
        "destination_customer_id": batch.dispatched_to_customer_id if batch else None,
        "destination_customer_name": name or None,
        "destination_location": location or None,
        "dispatched_to_label": f"{name} - {location}" if location else (name or None),
        "locked": True,
    }


# --------------------------------------------------------------------------- #
# NAME / ADDRESS SEEDING                                                       #
# --------------------------------------------------------------------------- #

def destination_customer(db: Session, dispatch_id: Optional[int]):
    if not dispatch_id:
        return None
    from backend.models.customers import Customer

    dest_id = db.scalar(
        select(DispatchBatch.dispatched_to_customer_id).where(
            DispatchBatch.dispatch_id == dispatch_id
        )
    )
    if not dest_id:
        return None
    return db.query(Customer).filter(Customer.customer_id == dest_id).first()


def build_issue_seed(
    db: Session,
    dispatch_id: Optional[int],
    origin_srf: Any = None,
    origin_customer: Any = None,
) -> Tuple[Optional[str], Optional[str]]:
    """Values pre-filled into certificate_issue_name / certificate_issue_adress.

    Mapped to a batch -> the DESTINATION branch (e.g. "Amazon Bangalore"), which is
    what must be printed. Not mapped -> today's behaviour (SRF override, then the
    customer that sent the inward).

    Both stay editable: an address straight from the customer master is often far too
    long for the certificate block, so the engineer trims it. Clearing a field falls
    back to the SRF value.
    """
    dest = destination_customer(db, dispatch_id)
    if dest is not None:
        return (
            (getattr(dest, "customer_details", None) or "").strip() or None,
            (getattr(dest, "bill_to_address", None) or "").strip() or None,
        )
    return (
        (getattr(origin_srf, "certificate_issue_name", None) or "").strip()
        or (getattr(origin_customer, "customer_details", None) or "").strip()
        or None,
        (getattr(origin_srf, "certificate_issue_adress", None) or "").strip()
        or (getattr(origin_customer, "bill_to_address", None) or "").strip()
        or None,
    )


def apply_template_overrides(eqp_map: Dict[str, Any], certificate: Any) -> Dict[str, Any]:
    """Override the printed customer block on the certificate template.

    Single source of truth used by ``build_template_data`` so PDF, preview, the QR
    view, the bulk ZIP and the customer portal all switch source together.
    Mutates and returns ``eqp_map``.
    """
    if certificate is None:
        return eqp_map
    if (getattr(certificate, "certificate_issue_name", None) or "").strip():
        eqp_map["customer_name"] = certificate.certificate_issue_name
    if (getattr(certificate, "certificate_issue_adress", None) or "").strip():
        eqp_map["customer_address"] = certificate.certificate_issue_adress
    return eqp_map