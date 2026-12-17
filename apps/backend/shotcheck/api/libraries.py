from typing import Annotated

from fastapi import APIRouter, Depends, Response

from shotcheck.api.dependencies import libraries
from shotcheck.schemas.library import LibraryCreate, LibraryResponse, LibraryUpdate
from shotcheck.services.library_service import LibraryService

router = APIRouter(prefix="/api/libraries", tags=["libraries"])
Service = Annotated[LibraryService, Depends(libraries)]


@router.get("", response_model=list[LibraryResponse])
def list_libraries(service: Service) -> list[LibraryResponse]:
    return service.list()


@router.post("", response_model=LibraryResponse, status_code=201)
def create_library(data: LibraryCreate, service: Service) -> LibraryResponse:
    return service.create(data)


@router.get("/{library_id}", response_model=LibraryResponse)
def get_library(library_id: str, service: Service) -> LibraryResponse:
    return service.get(library_id)


@router.patch("/{library_id}", response_model=LibraryResponse)
def rename_library(library_id: str, data: LibraryUpdate, service: Service) -> LibraryResponse:
    return service.rename(library_id, data)


@router.delete("/{library_id}", status_code=204)
def delete_library(library_id: str, service: Service) -> Response:
    service.delete(library_id)
    return Response(status_code=204)
