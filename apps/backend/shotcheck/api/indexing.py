from typing import Annotated

from fastapi import APIRouter, Depends, Request

from shotcheck.schemas.indexing import FailureResponse, JobResponse, JobStarted
from shotcheck.services.indexing_service import IndexingService

router = APIRouter(prefix="/api", tags=["indexing"])


def indexing(request: Request) -> IndexingService:
    return request.app.state.indexing


Service = Annotated[IndexingService, Depends(indexing)]


@router.post("/libraries/{library_id}/index", status_code=202, response_model=JobStarted)
def start_indexing(library_id: str, service: Service) -> JobStarted:
    return service.start(library_id)


@router.get("/index-jobs/{job_id}", response_model=JobResponse)
def get_job(job_id: str, service: Service) -> JobResponse:
    return service.get(job_id)


@router.get("/index-jobs/{job_id}/failures", response_model=list[FailureResponse])
def get_failures(job_id: str, service: Service) -> list[FailureResponse]:
    return service.failures(job_id)


@router.post("/index-jobs/{job_id}/cancel", response_model=JobResponse)
def cancel_job(job_id: str, service: Service) -> JobResponse:
    return service.cancel(job_id)
