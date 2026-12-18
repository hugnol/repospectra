from sqlalchemy import String
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column


class Base(DeclarativeBase):
    pass


class User(Base):
    __tablename__ = "users"

    id: Mapped[int] = mapped_column(primary_key=True)
    email: Mapped[str] = mapped_column(String(255))


class Item(Base):
    __tablename__: str = "items"

    id: Mapped[int] = mapped_column(primary_key=True)


# __tablename__ = "commented_table"
