from datetime import datetime
from typing import List, Optional

from pydantic import BaseModel, Field


class HTWMaxValMeasureErrFields(BaseModel):
    range_min: float = Field(..., example=100)
    range_max: float = Field(..., example=1500)
    un_percent: float = Field(..., example=0.15)
    is_active: bool = True


class HTWMaxValMeasureErrCreate(HTWMaxValMeasureErrFields):
    pass


class HTWMaxValMeasureErrUpdate(BaseModel):
    range_min: Optional[float] = None
    range_max: Optional[float] = None
    un_percent: Optional[float] = None


class HTWMaxValMeasureErrBatchRecordCreate(BaseModel):
    range_min: float = Field(..., example=100)
    range_max: float = Field(..., example=500)
    un_percent: float = Field(..., example=0.15)


class HTWMaxValMeasureErrBatchCreate(BaseModel):
    records: List[HTWMaxValMeasureErrBatchRecordCreate] = Field(..., min_length=1)


class HTWMaxValMeasureErrGroupStatusUpdate(BaseModel):
    is_active: bool


class HTWMaxValMeasureErrRecordStatusUpdate(BaseModel):
    is_active: bool


class HTWMaxValMeasureErrResponse(HTWMaxValMeasureErrFields):
    id: int
    batch_id: Optional[int] = None
    created_at: Optional[datetime] = None
    updated_at: Optional[datetime] = None

    class Config:
        from_attributes = True


class HTWMaxValMeasureErrBatchResponse(BaseModel):
    batch_id: int
    records: List[HTWMaxValMeasureErrResponse]
