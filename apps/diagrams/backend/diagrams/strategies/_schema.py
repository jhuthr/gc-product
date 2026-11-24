TITLE = {"type": "string", "minLength": 1, "maxLength": 255}
SOURCE = {"type": "string", "minLength": 1, "maxLength": 200_000, "description": "Mermaid source"}
VERSION = {"type": "integer", "minimum": 0}
EDIT = {
    "type": "object",
    "properties": {
        "old": {"type": "string", "minLength": 1, "description": "Text in the source, quoted exactly; must occur once unless replace_all"},
        "new": {"type": "string", "description": "What replaces it; \"\" deletes it"},
        "replace_all": {"type": "boolean", "description": "Replace every occurrence instead of exactly one"},
    },
    "required": ["old", "new"],
    "additionalProperties": False,
}


def params(properties: dict, required: tuple = ()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}
