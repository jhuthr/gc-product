"""Request-schema fragments shared by Tracks' strategies."""
NAME = {"type": "string", "minLength": 1, "maxLength": 255, "pattern": r"\S", "description": "Not blank"}
TEXT = {"type": "string", "maxLength": 1_000_000}
VERSION = {"type": "integer", "minimum": 0}
SLUG = {
    "type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$",
    "description": "Lowercase letters, digits and _, starting with a letter, at most 32 characters",
}
SLUGS = {"type": "array", "items": SLUG, "uniqueItems": True, "maxItems": 100}
ICON = {"type": "string", "maxLength": 64}
ENTITY_ID = {"type": "string", "pattern": "^gc://[0-9A-Za-z]+/[0-9A-Za-z]+$", "description": "An entity identifier, gc://<backend>/<local>"}
PRINCIPAL = {**ENTITY_ID, "description": "A person's or a service account's identifier"}
LINK = {"type": "string", "minLength": 1, "maxLength": 2000, "description": "An entity identifier or an https URL"}
CUSTOM_FIELDS = {
    "type": "array", "maxItems": 50,
    "items": {
        "type": "object",
        "properties": {"name": {"type": "string", "pattern": "^[a-z][a-z0-9_]{0,31}$"}, "label": NAME},
        "required": ["name", "label"], "additionalProperties": False,
    },
    "description": "The inputs a client shows for an item of this type, in order",
}


def params(properties: dict, required: tuple = ()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}


def some_of(properties: dict) -> dict:
    """An update: any of the properties, at least one."""
    return {**params(properties), "minProperties": 1}
