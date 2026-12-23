"""个人预约的创建、取消、查询和历史复订。可约规则来自 app.shared，与搜索一致。"""

from datetime import date, timedelta

from campus_common.auth import CurrentUser
from campus_common.db import constraint_errors
from campus_common.errors import AppError, not_found
from campus_common.pagination import Page, PageParams, paginate
from campus_common.timeutil import at_hour, now
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession
from sqlalchemy.orm import selectinload

from app import schemas as s
from app.models import Reservation, Room, Seat, SeatStatusLog, Violation
from app.rules import aload_rules
from app.shared import (
    active_reservations,
    check_slot,
    has_started,
    lock_room,
    overlaps,
    own_reservation,
    release_reservation,
    seat_rules,
)

# 并发下由排除约束兜底拒绝的冲突，与预检查返回同样的错误码
OVERLAP_ERRORS = {
    "no_seat_overlap": (409, "SEAT_NOT_AVAILABLE", "该座位在所选时段已被预约"),
    "no_user_overlap": (409, "USER_TIME_CONFLICT", "你在该时段已有预约"),
}


async def create_reservation(
    session: AsyncSession,
    user: CurrentUser,
    seat_id: int,
    slot: s.HourRange,
) -> s.Reservation:
    with constraint_errors(OVERLAP_ERRORS):
        async with session.begin():
            start_at, end_at = check_slot(slot, await aload_rules(session), now())
            room_id = await session.scalar(select(Seat.room_id).where(Seat.id == seat_id))
            if room_id is None:
                raise not_found("座位", seat_id)
            # 锁住教室后再读座位与教室状态，与并发的整室占用、停用串行
            await lock_room(session, room_id)
            rules = seat_rules(user, slot, start_at, end_at)
            results = (
                await session.execute(
                    select(*(rule.holds for rule in rules))
                    .select_from(Seat)
                    .join(Room, Room.id == Seat.room_id)
                    .where(Seat.id == seat_id)
                )
            ).one()
            for rule, holds in zip(rules, results, strict=True):
                if not holds:
                    raise rule.error()
            user_conflict = await session.scalar(
                active_reservations(start_at, end_at)
                .where(Reservation.user_id == user.id)
                .with_only_columns(Reservation.id)
                .limit(1)
            )
            if user_conflict is not None:
                raise AppError(*OVERLAP_ERRORS["no_user_overlap"])

            reservation = Reservation(
                user_id=user.id,
                seat_id=seat_id,
                room_id=room_id,
                start_at=start_at,
                end_at=end_at,
                status="booked",
            )
            session.add(reservation)
            await session.flush()
            session.add(
                SeatStatusLog(
                    seat_id=seat_id,
                    at=now(),
                    state="reserved",
                    source="M1_RESERVATION",
                    ref_id=reservation.id,
                    start_at=start_at,
                    end_at=end_at,
                )
            )
    return s.Reservation.model_validate(reservation, from_attributes=True)


async def rebook(
    session: AsyncSession,
    user: CurrentUser,
    reservation_id: int,
    slot: s.HourRange,
) -> s.Reservation:
    async with session.begin():
        seat_id = (await own_reservation(session, user, reservation_id)).seat_id
    return await create_reservation(session, user, seat_id, slot)


async def cancel_reservation(
    session: AsyncSession,
    user: CurrentUser,
    reservation_id: int,
) -> s.Reservation:
    async with session.begin():
        reservation = await own_reservation(session, user, reservation_id, for_update=True)
        if reservation.status != "booked":
            raise AppError(409, "RESERVATION_STATE_CONFLICT", "当前预约状态不能取消")
        at = now()
        if has_started(reservation.start_at, at):
            raise AppError(409, "RESERVATION_STATE_CONFLICT", "预约已经开始，不能取消")
        release_reservation(session, reservation, "USER", at=at)
        await session.flush()
    return s.Reservation.model_validate(reservation, from_attributes=True)


async def my_reservations(
    session: AsyncSession,
    user: CurrentUser,
    *,
    status: s.ReservationStatus | None,
    params: PageParams,
) -> Page[s.ReservationDetail]:
    conditions = [Reservation.user_id == user.id]
    if status is not None:
        conditions.append(Reservation.status == status)
    return await paginate(
        session,
        select(Reservation)
        .where(*conditions)
        .options(selectinload(Reservation.seat), selectinload(Reservation.room))
        .order_by(Reservation.start_at.desc(), Reservation.id.desc()),
        params,
        lambda row: s.ReservationDetail.model_validate(row, from_attributes=True),
    )


async def list_reservations(
    session: AsyncSession,
    *,
    date_from: date | None,
    date_to: date | None,
    room_id: int | None,
    status: s.ReservationStatus | None,
    params: PageParams,
) -> Page[s.ReservationDetail]:
    """管理端按日期范围、教室、状态查看预约情况（新的在前）。"""
    if date_from is not None and date_to is not None and date_to < date_from:
        raise AppError(400, "INVALID_DATE_RANGE", "结束日期不能早于开始日期")
    conditions = []
    if room_id is not None:
        if await session.get(Room, room_id) is None:
            raise not_found("教室", room_id)
        conditions.append(Reservation.room_id == room_id)
    if status is not None:
        conditions.append(Reservation.status == status)
    if date_from is not None or date_to is not None:
        range_start = at_hour(date_from, 0) if date_from is not None else None
        range_end = at_hour(date_to + timedelta(days=1), 0) if date_to is not None else None
        if range_start is not None and range_end is not None:
            conditions.append(overlaps(Reservation.start_at, Reservation.end_at, range_start, range_end))
        elif range_start is not None:
            conditions.append(Reservation.end_at > range_start)
        else:
            conditions.append(Reservation.start_at < range_end)
    return await paginate(
        session,
        select(Reservation)
        .where(*conditions)
        .options(selectinload(Reservation.seat), selectinload(Reservation.room))
        .order_by(Reservation.start_at.desc(), Reservation.id.desc()),
        params,
        lambda row: s.ReservationDetail.model_validate(row, from_attributes=True),
    )


async def my_violations(
    session: AsyncSession,
    user: CurrentUser,
    params: PageParams,
) -> Page[s.ViolationOut]:
    return await paginate(
        session,
        select(Violation, Reservation, Room, Seat)
        .join(Reservation, Reservation.id == Violation.reservation_id)
        .join(Room, Room.id == Reservation.room_id)
        .join(Seat, Seat.id == Reservation.seat_id)
        .where(Violation.user_id == user.id)
        .order_by(Violation.created_at.desc(), Violation.id.desc()),
        params,
        lambda row: s.ViolationOut(
            id=row[0].id,
            reservation_id=row[0].reservation_id,
            created_at=row[0].created_at,
            room=s.Room.model_validate(row[2], from_attributes=True),
            seat=s.Seat.model_validate(row[3], from_attributes=True),
            start_at=row[1].start_at,
            end_at=row[1].end_at,
        ),
    )
