"""种子数据（幂等，约定见 campus_common.seeding）：默认报修分类与升级规则，所有环境都写入，已存在则不覆盖。"""

from datetime import timedelta

from campus_common.params import seed_params
from campus_common.seeding import reset_sequences, run_seed
from campus_common.timeutil import at_hour, now
from sqlalchemy.dialects.postgresql import insert

from app.config import settings
from app.models import Setting, UserSnapshot, WorkOrder, WorkOrderEvent
from app.schemas import RepairSettings


def seed_base(session) -> None:
    seed_params(session, Setting, RepairSettings())


def seed_demo(session) -> None:
    """待派单与已验收样例，不下架教室、不发消息、不启动超时计时。"""
    cases = [
        ("照明", "后排灯管间歇闪烁", "更换灯管并测试"),
        ("空调", "靠窗空调出风口滴水", "清理冷凝水排水管"),
        ("桌椅", "左侧第三排椅背松动", "重新紧固椅背螺栓"),
        ("插座", "靠墙插座面板松动", "断电后更换面板并验电"),
        ("网络", "讲台网络接口连接不稳定", "更换网线并测试连通性"),
        ("其他", "前门闭门器无法缓冲", "调整闭门器阻尼"),
        ("照明", "白板上方灯带不亮", "更换灯带驱动器"),
        ("桌椅", "窗边桌面支架晃动", "更换支架"),
        ("空调", "室内机运行时发出异响", "固定松动外壳"),
        ("网络", "无线网络频繁掉线", "检查接入点供电"),
        ("插座", "导轨插座滑块无法固定", "更换滑块"),
        ("其他", "投影幕布无法收回", "检修电机"),
    ]
    for uid, username, name, dept in [
        (1, "student", "演示学生", 1),
        (8, "dispatcher", "维修调度员", None),
        (9, "worker", "维修工", None),
    ]:
        session.execute(
            insert(UserSnapshot)
            .values(id=uid, username=username, name=name, dept_id=dept)
            .on_conflict_do_nothing()
        )
    today = now().date()
    for i, (category, description, solution) in enumerate(cases):
        created = at_hour(today - timedelta(days=len(cases) - i), 9)
        events = [("report", 1, "submitted", description)]
        closed = i < 9
        if closed:
            events.extend(
                [
                    ("dispatch", 8, "dispatched", None),
                    ("start", 9, "in_progress", None),
                    ("complete", 9, "pending_acceptance", solution),
                    ("accept", 1, "closed", "复查正常"),
                ]
            )
        changed = created + timedelta(hours=len(events) - 1)
        oid = session.scalar(
            insert(WorkOrder)
            .values(
                id=1001 + i,
                room_id=1 + i % 3,
                reporter_id=1,
                category=category,
                description=description,
                status=events[-1][2],
                created_at=created,
                updated_at=changed,
                status_changed_at=changed,
                assignee_id=9 if closed else None,
                deadline_at=created + timedelta(days=1) if closed else None,
                completed_at=changed - timedelta(hours=1) if closed else None,
                closed_by=1 if closed else None,
                rating=4 + i % 2 if closed else None,
                rating_comment="复查正常" if closed else None,
            )
            .on_conflict_do_nothing()
            .returning(WorkOrder.id)
        )
        if oid is None:
            continue
        previous = None
        for hour, (action, actor, status, note) in enumerate(events):
            session.add(
                WorkOrderEvent(
                    order_id=oid,
                    at=created + timedelta(hours=hour),
                    actor_id=actor,
                    action=action,
                    from_status=previous,
                    to_status=status,
                    note=note,
                )
            )
            previous = status
    reset_sequences(session, settings.db_schema, ["work_orders"])


if __name__ == "__main__":
    run_seed(settings, seed_base, seed_demo)
