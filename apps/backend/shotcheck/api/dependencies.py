from fastapi import Request

from shotcheck.services.library_service import LibraryService


def libraries(request: Request) -> LibraryService:
    return LibraryService(
        request.app.state.database, request.app.state.thumbnails, request.app.state.develop,
        request.app.state.renditions,
    )
