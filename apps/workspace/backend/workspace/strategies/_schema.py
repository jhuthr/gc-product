ADDRESS = {"type": "string", "minLength": 1, "maxLength": 1024}
COORDINATE = {"type": "number"}
SIZE = {"type": "number", "minimum": 120, "maximum": 20000}


def params(properties: dict, required: tuple = ()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}
