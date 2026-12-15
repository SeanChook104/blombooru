"""Compatibility endpoint for the fork's browser importer."""
import io
import json
import uuid
from typing import List, Optional
from fastapi import APIRouter, Depends, File, Form, HTTPException, UploadFile
from PIL import Image
from sqlalchemy.orm import Session
from ...auth import require_admin_mode
from ...config import settings
from ...database import get_db
from ...models import User
from ...schemas import RatingEnum, MediaCreatedResponse
from ...utils.media_helpers import get_unique_filename, sanitize_filename
from .ingestion import process_and_save_media

router = APIRouter()

@router.post('/ugoira-gif', response_model=MediaCreatedResponse)
async def upload_ugoira_gif(
    frames: List[UploadFile] = File(...), delays: str = Form(...),
    rating: RatingEnum = Form(RatingEnum.safe), tags: str = Form(''),
    album_ids: Optional[str] = Form(None), source: Optional[str] = Form(None),
    category_hints: Optional[str] = Form(None), filename_base: Optional[str] = Form(None),
    current_user: User = Depends(require_admin_mode), db: Session = Depends(get_db),
):
    images = []
    file_path = None
    try:
        try:
            durations = json.loads(delays)
            if not isinstance(durations, list) or len(durations) != len(frames) or not frames:
                raise ValueError()
            durations = [max(1, int(d)) for d in durations]
        except (ValueError, TypeError):
            raise HTTPException(status_code=400, detail='Invalid delays payload')
        for frame in frames:
            try:
                with Image.open(io.BytesIO(await frame.read())) as img:
                    images.append(img.convert('RGBA'))
            except (OSError, ValueError):
                raise HTTPException(status_code=400, detail='Invalid animation frame')
        base = sanitize_filename(filename_base or f'ugoira_{uuid.uuid4().hex[:8]}')
        filename = get_unique_filename(settings.ORIGINAL_DIR, f'{base}.gif')
        file_path = settings.ORIGINAL_DIR / filename
        images[0].save(file_path, format='GIF', save_all=True, append_images=images[1:],
                       duration=durations, loop=0, optimize=False, disposal=2)
        return process_and_save_media(db, file_path, filename, rating, tags,
                                      album_ids, source, category_hints, merge_duplicate_tags=True)
    except Exception:
        if file_path is not None:
            file_path.unlink(missing_ok=True)
        raise
    finally:
        for img in images:
            img.close()
