from typing import Annotated

from fastapi import APIRouter, Depends, Request

from shotcheck.schemas.search import SearchRequest, SearchResponse
from shotcheck.services.search_service import SearchService

router = APIRouter(prefix="/api", tags=["search"])


def search_service(request: Request) -> SearchService:
    return SearchService(
        request.app.state.database, request.app.state.embeddings, request.app.state.vectors
    )


@router.post("/libraries/{library_id}/search", response_model=SearchResponse)
def search(
    library_id: str, data: SearchRequest, service: Annotated[SearchService, Depends(search_service)]
) -> SearchResponse:
    return service.search(library_id, data)
