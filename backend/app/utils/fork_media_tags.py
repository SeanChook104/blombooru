def get_auto_tags_for_file_type(file_type: str) -> list[str]:
    """Return automatic tags based on detected file type."""
    if file_type == "video":
        return ["animated", "video"]
    if file_type == "gif":
        return ["animated", "animated_gif"]
    return []
