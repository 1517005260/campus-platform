"""种子数据（幂等，约定见 campus_common.seeding）。

- 基础数据（所有环境）：预约参数默认值。
- 演示数据（SEED_DEMO=true）：演示教室、开放时间与座位，使用固定 ID。
"""

from datetime import timedelta

from campus_common.params import seed_params
from campus_common.seeding import reset_sequences, run_seed
from campus_common.timeutil import at_hour, now
from sqlalchemy import select
from sqlalchemy.dialects.postgresql import insert

from app.config import settings
from app.models import Reservation, Room, RoomOpenHour, Seat, SeatStatusLog, Setting
from app.schemas import SeatSettings

DEMO_ROOMS = [
    dict(
        id=1,
        building="第三教学楼",
        floor=1,
        name="H3106",
        type="classroom",
        dept_id=None,
        capacity=60,
        is_study_room=True,
        is_whole_bookable=True,
    ),
    dict(
        id=2,
        building="光华楼",
        floor=2,
        name="图书馆自习室 A",
        type="library",
        dept_id=None,
        capacity=80,
        is_study_room=True,
        is_whole_bookable=False,
    ),
    dict(
        id=3,
        building="计算机楼",
        floor=3,
        name="CS-301",
        type="classroom",
        dept_id=1,
        capacity=40,
        is_study_room=True,
        is_whole_bookable=True,
    ),
]


# 100 以后单独分段，给旧演示环境中手工建的教室留出空间。
# 编号、楼宇、楼层、名称、类型、院系、座位数、是否可整借
EXTRA_ROOMS = [
    (101, "第二教学楼", 1, "H2104", "classroom", None, 48, True),
    (102, "第二教学楼", 2, "H2208", "classroom", None, 36, True),
    (103, "第三教学楼", 2, "H3205", "classroom", None, 60, True),
    (104, "光华楼", 3, "南区阅览室", "library", None, 72, False),
    (105, "光华楼", 4, "北区静音阅览室", "library", None, 48, False),
    (106, "学生活动中心", 1, "共享学习区", "other", None, 24, False),
    (107, "学生活动中心", 2, "小组研讨室", "other", None, 12, True),
    (108, "计算机楼", 2, "算法研讨室", "classroom", 1, 24, True),
    (109, "数学楼", 3, "数学自习室", "classroom", 2, 36, True),
    (110, "物理楼", 2, "物理研讨室", "classroom", 3, 24, True),
    (111, "经济楼", 1, "案例讨论室", "classroom", 4, 24, True),
    (112, "管理楼", 4, "管理自习室", "classroom", 5, 36, False),
    (113, "新闻楼", 2, "采编研讨室", "classroom", 6, 24, True),
    (114, "人文楼", 3, "中文阅览室", "library", 7, 36, False),
    (115, "外文楼", 2, "外语学习室", "classroom", 8, 24, True),
]
DEMO_ROOMS.extend(
    dict(
        id=rid,
        building=building,
        floor=floor,
        name=name,
        type=kind,
        dept_id=dept,
        capacity=count,
        is_study_room=True,
        is_whole_bookable=whole,
    )
    for rid, building, floor, name, kind, dept, count, whole in EXTRA_ROOMS
)
SEAT_COUNTS = {room[0]: room[6] for room in EXTRA_ROOMS}


def _history(session, room_ids):
    """只为新建的公共教室生成过去四周的已完成预约，不占用未来时段。"""
    today = now().date()
    for i in range(28):
        room_id = 101 + i % 6
        if room_id not in room_ids:
            continue
        start = at_hour(today - timedelta(days=28 - i), 10 + i % 4)
        end = start + timedelta(hours=1 + i % 3)
        created = start - timedelta(days=1)
        seat_id = room_id * 100 + 1 + i % 12
        if session.scalar(select(Seat.id).where(Seat.id == seat_id, Seat.room_id == room_id)) is None:
            continue
        rid = session.scalar(
            insert(Reservation)
            .values(
                id=1001 + i,
                user_id=1 if i % 2 else 2,
                room_id=room_id,
                seat_id=seat_id,
                start_at=start,
                end_at=end,
                status="completed",
                checked_in_at=start,
                created_at=created,
                updated_at=end,
            )
            .on_conflict_do_nothing()
            .returning(Reservation.id)
        )
        if rid is not None:
            session.add(
                SeatStatusLog(
                    seat_id=seat_id,
                    ref_id=rid,
                    source="M1_RESERVATION",
                    state="reserved",
                    at=created,
                    start_at=start,
                    end_at=end,
                )
            )


def seed_base(session) -> None:
    seed_params(session, Setting, SeatSettings())


def seed_demo(session) -> None:
    """开放时间与座位只随新写入的教室一起写入；已存在或被占用 ID 的教室不改动。"""
    new_rooms = session.scalars(
        insert(Room).values(DEMO_ROOMS).on_conflict_do_nothing().returning(Room.id)
    ).all()
    if new_rooms:
        hours = [
            dict(
                id=room_id * 10 + d,
                room_id=room_id,
                weekday=d,
                open_hour=9 if room_id >= 101 and d >= 5 else 8,
                close_hour=20 if room_id >= 101 and d >= 5 else 22,
            )
            for room_id in new_rooms
            for d in range(7)
        ]
        session.execute(insert(RoomOpenHour).values(hours).on_conflict_do_nothing())
        outlets = ["fixed", "none", "rail", "none"]
        seats = [
            dict(
                id=room_id * 100 + i,
                room_id=room_id,
                code=f"{chr(65 + (i - 1) // 12)}-{(i - 1) % 12 + 1:02d}",
                outlet=outlets[i % 4],
            )
            for room_id in new_rooms
            for i in range(1, SEAT_COUNTS.get(room_id, 12) + 1)
        ]
        session.execute(insert(Seat).values(seats).on_conflict_do_nothing())
        _history(session, new_rooms)
    reset_sequences(session, settings.db_schema, ["rooms", "room_open_hours", "seats", "reservations"])


if __name__ == "__main__":
    run_seed(settings, seed_base, seed_demo)
