from sandbox import coding_agents, conf

NAME = {"type": "string", "maxLength": 255, "description": "What people call it"}
PORTS = {
    "type": "array", "maxItems": conf.MAX_PORTS, "uniqueItems": True,
    "items": {"type": "integer", "minimum": 1, "maximum": 65535},
    "description": "App ports served as preview links, such as 3000 for a dev server",
}
STOP_AFTER = {
    "type": "integer", "minimum": conf.MIN_STOP_AFTER, "maximum": conf.MAX_STOP_AFTER,
    "description": "Minutes with no use before it stops by itself",
}
API_KEY_AGENTS = {
    "type": "array", "uniqueItems": True, "items": {"type": "string", "enum": sorted(coding_agents.API_KEYS)},
    "description": (
        "The coding agents that run on their provider's API key in it, billed to the owner's key, rather than on a "
        "plan: " + ", ".join(f"{agent} on {key}" for agent, key in sorted(coding_agents.API_KEYS.items()))
        + ". Only where the person has said so in as many words. None by default"
    ),
}
KEEP_SAVED_FOR = {
    "type": "integer", "minimum": 1,
    "description": "Days its saved state is kept while it is stopped; after that its disk is gone",
}
# As long as a command `RunCommand` takes, which is how it is run.
SETUP_MAX = 32768
SETUP = {
    "type": "string", "maxLength": SETUP_MAX,
    "description": (
        "A shell script run once in each sandbox created from the environment, in /workspace, in a login shell "
        "with the creator's secrets. Such as: set -e; git clone https://github.com/you/app.git; cd app; npm install. "
        "Never put a credential in it: store those as secrets"
    ),
}


def image_schema(description: str) -> dict:
    """A configured image's name: a caller picks one of the deployment's, never an image at the provider."""
    schema = {"type": "string", "description": description}
    names = list(conf.images())
    if names:
        schema["enum"] = names
    return schema


def size_schema(description: str) -> dict:
    """A configured size's name."""
    schema = {"type": "string", "description": description}
    names = list(conf.sizes())
    if names:
        schema["enum"] = names
    return schema


def params(properties: dict, required: tuple = ()) -> dict:
    return {"type": "object", "properties": properties, "required": list(required), "additionalProperties": False}
