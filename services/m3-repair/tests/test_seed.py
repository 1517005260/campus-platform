import pytest
from app.models import WorkOrder, WorkOrderEvent
from app.seed import seed_demo
from sqlalchemy import select


@pytest.mark.db
def test_demo_timeline_is_repeatable_and_preserves_existing_orders(db):
    seed_demo(db)
    db.commit()
    db.get(WorkOrder, 1001).description = "原有工单"
    db.commit()
    seed_demo(db)
    db.commit()
    orders = db.scalars(select(WorkOrder)).all()
    assert len(orders) == 12
    assert db.get(WorkOrder, 1001).description == "原有工单"
    assert sum(o.status == "submitted" for o in orders) == 3
    for order in orders:
        events = db.scalars(
            select(WorkOrderEvent).where(WorkOrderEvent.order_id == order.id).order_by(WorkOrderEvent.id)
        ).all()
        assert [e.action for e in events] == (
            ["report"]
            if order.status == "submitted"
            else ["report", "dispatch", "start", "complete", "accept"]
        )
        assert events[-1].to_status == order.status
        assert events[-1].at == order.status_changed_at
        assert not order.blocks_room
