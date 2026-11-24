"""A Django system check: a backend that cannot run the syntax check says so at
startup, instead of failing on the first diagram anyone saves."""
from django.core.checks import Error, register

from diagrams.syntax import problems


@register()
def syntax_check_available(app_configs, **kwargs):
    return [Error(problem, id='diagrams.E001') for problem in problems()]
