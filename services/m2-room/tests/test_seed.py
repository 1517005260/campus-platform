import pytest
from app.models import Application, ApprovalRecord
from app.seed import seed_demo
from sqlalchemy import select


@pytest.mark.db
def test_demo_history_is_repeatable_and_does_not_hold_rooms(db):
    seed_demo(db)
    db.commit()
    db.get(Application, 1001).purpose = "保留本地内容"
    db.commit()
    seed_demo(db)
    db.commit()
    applications = db.scalars(select(Application)).all()
    assert len(applications) == 12
    assert db.get(Application, 1001).purpose == "保留本地内容"
    records = db.scalars(select(ApprovalRecord)).all()
    assert len(records) == len(applications)
    for record in records:
        app = db.get(Application, record.application_id)
        assert app.m1_block_id is None
        assert (
            app.status == {"withdraw": "withdrawn", "expire": "expired", "reject": "rejected"}[record.action]
        )
        assert app.created_at < record.at <= app.deadline_at < app.start_at
