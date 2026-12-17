"""The built-in work item types: the type catalog every deployment holds (TRACKS_TDD.md, Type catalog).

`manifests.py` declares them as entities in the catalog, so adding one here reaches every deployment on its
next migrate, and any project can add it from the catalog. A new project starts with a copy of each. A copy
is the project's own: changing a type here never changes a project's."""
from tracks.entities import TypeColor


def work(stage_id: str, name: str, hands_over: str | None = None, doer: str = 'agent') -> dict:
    return {'id': stage_id, 'name': name, 'kind': 'work', 'doer': doer, 'hands_over': hands_over}


def review(stage_id: str, name: str) -> dict:
    return {'id': stage_id, 'name': name, 'kind': 'review', 'doer': 'owner', 'hands_over': None}


# What the catalog's stages hand over. A type added from the catalog brings the ones its stages need into
# the project, unless the project has one with the same id or name.
ARTIFACTS = [
    {'id': 'pull_request', 'name': 'Pull request', 'form': 'text', 'entity_type': None},
    {'id': 'document', 'name': 'Document', 'form': 'document', 'entity_type': None},
]

# In catalog order. Each is a WorkItemType's fields.
TYPES = [
    {'slug': 'epic', 'name': 'Epic', 'icon': 'epic', 'color': TypeColor.EMBER,
     'description': 'A large outcome, with the features and tasks that make it up under it.'},
    {'slug': 'feature', 'name': 'Feature', 'icon': 'feature', 'color': TypeColor.SAFFRON,
     'description': 'Something people will be able to do, made of the tasks under it.'},
    {'slug': 'task', 'name': 'Task', 'icon': 'task', 'color': TypeColor.NONE,
     'description': 'A piece of work to do. Open, then done.'},
    {'slug': 'code', 'name': 'Coding task', 'icon': 'wrench', 'color': TypeColor.COBALT,
     'description': 'An agent plans the change and you review the plan; it builds it in a sandbox and you '
                    'review the pull request.',
     'stages': [work('plan', 'Plan', 'document'), review('plan_review', 'Plan review'),
                work('build', 'Build', 'pull_request'), review('code_review', 'Code review')],
     'start_in': 'now', 'attaches': ['sandbox']},
    {'slug': 'bug', 'name': 'Bug', 'icon': 'bug', 'color': TypeColor.EMBER,
     'description': 'Something broken. An agent fixes it in a sandbox and you review the pull request.',
     'stages': [work('fix', 'Fix', 'pull_request'), review('review', 'Review')],
     'attaches': ['sandbox']},
    {'slug': 'research', 'name': 'Research', 'icon': 'flask', 'color': TypeColor.LAGOON,
     'description': 'A question to answer. An agent investigates and writes up what it found for you to review.',
     'stages': [work('investigate', 'Investigate', 'document'), review('review', 'Review')],
     'attaches': ['sandbox']},
    {'slug': 'design_doc', 'name': 'Design doc', 'icon': 'doc', 'color': TypeColor.MOSS,
     'description': 'A design to agree on. An agent drafts it and you review it.',
     'stages': [work('draft', 'Draft', 'document'), review('review', 'Review')]},
]


def fields_of(definition: dict) -> dict:
    """A catalog type's fields, complete, as a WorkItemType holds them."""
    return {
        'slug': definition['slug'], 'name': definition['name'], 'description': definition.get('description', ''),
        'icon': definition.get('icon', ''), 'color': definition.get('color', TypeColor.NONE),
        'stages': [dict(stage) for stage in definition.get('stages', [])],
        'start_in': definition.get('start_in'), 'attaches': list(definition.get('attaches', [])),
        'layout': dict(definition.get('layout', {})),
    }
