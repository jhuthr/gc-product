"""Tests against real machines at a provider. They cost money and take minutes,
so each is skipped unless its provider's test key is set, and none runs in CI.

    DAYTONA_TEST_API_KEY=... python manage.py test sandbox.live

Use the key of a provider project kept for tests: the tests delete what they
make, and some delete everything in the project that no sandbox owns."""
