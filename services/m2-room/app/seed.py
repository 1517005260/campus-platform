"""种子数据（幂等，约定见 campus_common.seeding）：默认审批流与申请参数，所有环境都写入，已存在则不覆盖。"""

from datetime import timedelta

from campus_common.params import seed_params
from campus_common.seeding import reset_sequences, run_seed
from campus_common.timeutil import at_hour, now
from sqlalchemy.dialects.postgresql import insert

from app.config import settings
from app.models import Application, ApprovalFlow, ApprovalRecord, Setting
from app.schemas import ApprovalFlow as FlowIn
from app.schemas import FlowLevel, RoomSettings

DEFAULT_FLOWS = [
    FlowIn(
        name="默认两级审批",
        levels=[
            FlowLevel(level=1, scope="dept", approver_perm="room:approve", timeout_hours=48),
            FlowLevel(level=2, scope="school", approver_perm="room:approve_school", timeout_hours=48),
        ],
    )
]


def seed_base(session) -> None:
    seed_params(session, Setting, RoomSettings())
    for flow in DEFAULT_FLOWS:
        session.execute(
            insert(ApprovalFlow)
            .values(
                **flow.model_dump(exclude={"levels"}),
                levels=[lv.model_dump(mode="json") for lv in flow.levels],
            )
            .on_conflict_do_nothing(index_elements=["name"])
        )


def seed_demo(session) -> None:
    """演示申请只用不占用教室的终态，避免启动时触发跨服务写入。"""
    topics = [
        "算法读书会",
        "编译原理答疑",
        "开源项目交流",
        "新生经验分享",
        "数据库课程讨论",
        "软件工程答辩彩排",
        "志愿服务培训",
        "学生社团例会",
        "计算机网络复习",
        "学术海报交流",
        "程序设计集训",
        "创新实践分享",
    ]
    today = now().date()
    levels = [lv.model_dump(mode="json") for lv in DEFAULT_FLOWS[0].levels]
    for i, topic in enumerate(topics):
        start = at_hour(today - timedelta(days=len(topics) - i), 16)
        created = start - timedelta(days=3)
        status, action, comment = [
            ("withdrawn", "withdraw", "活动改期，撤回后重新申请"),
            ("rejected", "reject", "请补充活动负责人和设备需求"),
            ("expired", "expire", None),
        ][i % 3]
        acted = created + timedelta(hours=48 if action == "expire" else 2)
        aid = session.scalar(
            insert(Application)
            .values(
                id=1001 + i,
                applicant_id=1,
                applicant_dept_id=1,
                applicant_username="student",
                applicant_name="演示学生",
                room_id=1,
                room_name="第三教学楼 H3106",
                start_at=start,
                end_at=start + timedelta(hours=2),
                purpose=topic,
                attendees=12 + i * 2,
                status=status,
                flow_snapshot=levels,
                current_level=1,
                created_at=created,
                updated_at=acted,
                deadline_at=created + timedelta(hours=48),
            )
            .on_conflict_do_nothing()
            .returning(Application.id)
        )
        if aid is None:
            continue
        actor = {
            "withdraw": (1, "student", "演示学生", 1),
            "reject": (6, "dept_approver", "院系审批人", 1),
            "expire": (None, None, None, None),
        }[action]
        session.add(
            ApprovalRecord(
                application_id=aid,
                level=1,
                approver_id=actor[0],
                approver_username=actor[1],
                approver_name=actor[2],
                approver_dept_id=actor[3],
                action=action,
                comment=comment,
                at=acted,
            )
        )
    reset_sequences(session, settings.db_schema, ["applications"])


if __name__ == "__main__":
    run_seed(settings, seed_base, seed_demo)
