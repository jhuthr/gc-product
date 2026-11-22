# Define Django models here only for entity types that need their own columns.
# Entities storing everything in `attributes` need no model at all.
#
#     from django.db import models
#     from graphcore.public.persistence.django import EntityModel
#
#     class BoardModel(EntityModel):
#         slug = models.CharField(max_length=100, db_index=True)
#
# A model with its own columns also needs one `bind_storage` line so the
# kernel knows to read and write them - see persistence.py in this package.
#
# After adding one: `python manage.py makemigrations workspace` and commit
# the migration into this package. Vanilla Django, no framework machinery.
