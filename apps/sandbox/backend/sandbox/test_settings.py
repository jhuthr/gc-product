# Runs this app's tests without a project:
#     python -m django test sandbox --settings=sandbox.test_settings
# Inside a project, `graphcore test` runs them with the project's settings.
from graphcore.public.test_settings import app_test_settings

globals().update(app_test_settings('sandbox'))
