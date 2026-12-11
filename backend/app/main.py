from fastapi import FastAPI, Request
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse

from .config import settings
from .expedition.service import ExpeditionError
from .routers import auth, climbs, coach, expeditions, sessions, stats, training, videos

app = FastAPI(title="Ascent API", version="0.1.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
)

app.include_router(auth.router)
app.include_router(climbs.router)
app.include_router(sessions.router)
app.include_router(stats.router)
app.include_router(videos.router)
app.include_router(coach.router)
app.include_router(training.router)
app.include_router(expeditions.router)


@app.exception_handler(ExpeditionError)
async def _expedition_error(_: Request, exc: ExpeditionError) -> JSONResponse:
    """The expedition service raises plain exceptions so it stays free of HTTP."""
    return JSONResponse(status_code=exc.status_code, content={"detail": exc.detail})


@app.get("/health", tags=["meta"])
def health() -> dict[str, str]:
    return {"status": "ok"}
