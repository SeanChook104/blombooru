import unittest
from unittest.mock import patch

from pydantic import ValidationError

from backend.app.models import CanvasHistory, FileTypeEnum, Media, RatingEnum
from backend.app.routes.canvas_history import (clear_canvas_history,
                                               record_canvas,
                                               reset_canvas_open_counts)
from backend.app.routes.media.crud import update_media
from backend.app.schemas import CanvasHistoryCreate, MediaUpdate
from backend.app.utils.media_sort import apply_media_sort
from backend.app.utils.search_parser import (apply_search_criteria,
                                             parse_search_query)
from tests.test_base import AsyncBackupTestBase


class CanvasOpenCountTests(AsyncBackupTestBase):
    def setUp(self):
        super().setUp()
        for media_id, file_type in enumerate(
            (FileTypeEnum.image, FileTypeEnum.gif, FileTypeEnum.video), start=1
        ):
            self.db.add(Media(
                id=media_id,
                filename=f"{media_id}",
                path=f"media/original/{media_id}",
                hash=f"hash{media_id}",
                file_type=file_type,
                file_size=1,
                rating=RatingEnum.safe,
            ))
        self.db.commit()

        patcher = patch("backend.app.routes.canvas_history.invalidate_media_cache")
        self.invalidate = patcher.start()
        self.addCleanup(patcher.stop)

    async def open_canvas(self, *media_ids, **kwargs):
        data = CanvasHistoryCreate(media_ids=list(media_ids), **kwargs)
        return await record_canvas(data=data, current_user=None, db=self.db)

    def counts(self):
        self.db.expire_all()
        return [m.canvas_open_count for m in self.db.query(Media).order_by(Media.id)]

    async def test_new_and_reopened_sets_are_counted(self):
        await self.open_canvas(1, 2)
        await self.open_canvas(2, 1)
        await self.open_canvas(2, 3)

        self.assertEqual(self.counts(), [2, 3, 1])
        self.assertEqual(self.db.query(CanvasHistory).count(), 2)
        self.assertEqual(self.invalidate.call_count, 3)

    async def test_reload_updates_history_without_counting(self):
        first = await self.open_canvas(1)
        self.invalidate.reset_mock()
        reloaded = await self.open_canvas(1, count_open=False)

        self.assertEqual(self.counts(), [1, 0, 0])
        self.assertEqual(reloaded["id"], first["id"])
        self.assertGreater(reloaded["last_opened_at"], first["last_opened_at"])
        self.invalidate.assert_not_called()

    async def test_duplicate_and_missing_ids(self):
        await self.open_canvas(1, 1, 999)
        self.assertEqual(self.counts(), [1, 0, 0])

    async def test_clearing_history_keeps_counts(self):
        await self.open_canvas(1)
        await clear_canvas_history(current_user=None, db=self.db)
        self.assertEqual(self.counts(), [1, 0, 0])

    async def patch_media(self, media_id, **updates):
        with patch("backend.app.routes.media.crud.invalidate_media_cache") as invalidate, \
                patch("backend.app.routes.media.crud.invalidate_media_item_cache"), \
                patch("backend.app.routes.media.crud.invalidate_tag_cache"):
            await update_media(
                media_id=media_id, updates=MediaUpdate(**updates), current_user=None, db=self.db
            )
        return invalidate

    async def test_count_can_be_set_manually(self):
        await self.open_canvas(1, 2)
        invalidate = await self.patch_media(1, canvas_open_count=40)
        invalidate.assert_called_once()
        await self.patch_media(2, canvas_open_count=0)
        self.assertEqual(self.counts(), [40, 0, 0])

        await self.open_canvas(1)
        self.assertEqual(self.counts(), [41, 0, 0])

    async def test_other_edits_leave_count_alone(self):
        await self.open_canvas(1)
        await self.patch_media(1, source="https://example.com")
        await self.patch_media(1, canvas_open_count=None)
        self.assertEqual(self.counts(), [1, 0, 0])

    async def test_setting_count_and_parent_together_refreshes_lists(self):
        invalidate = await self.patch_media(1, canvas_open_count=5, parent_id=2)
        invalidate.assert_called_once()

    def test_out_of_range_counts_are_rejected(self):
        for value in (-1, 1.5, 2147483648):
            with self.subTest(value=value), self.assertRaises(ValidationError):
                MediaUpdate(canvas_open_count=value)

    async def test_reset_zeroes_all_counts_and_keeps_history(self):
        await self.open_canvas(1, 2)
        await self.open_canvas(2)
        self.invalidate.reset_mock()

        result = await reset_canvas_open_counts(current_user=None, db=self.db)

        self.assertEqual(result, {"reset": 2})
        self.assertEqual(self.counts(), [0, 0, 0])
        self.assertEqual(self.db.query(CanvasHistory).count(), 2)
        self.invalidate.assert_called_once()

    async def test_sorting_by_canvas_opens(self):
        await self.open_canvas(1, 2)
        await self.open_canvas(2)

        def search(query):
            parsed = parse_search_query(query)
            return [m.id for m in apply_search_criteria(self.db.query(Media), parsed, self.db)]

        def dropdown(order):
            return [m.id for m in apply_media_sort(self.db.query(Media), "canvas_opens", order)]

        self.assertEqual(search("order:canvas_opens"), [2, 1, 3])
        self.assertEqual(search("sort:canvas_opens_desc"), [2, 1, 3])
        self.assertEqual(search("order:canvas_opens_asc"), [3, 1, 2])
        self.assertEqual(dropdown("desc"), [2, 1, 3])
        self.assertEqual(dropdown("asc"), [3, 1, 2])


if __name__ == "__main__":
    unittest.main()
