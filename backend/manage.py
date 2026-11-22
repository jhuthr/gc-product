#!/usr/bin/env python
import os
import sys

from dotenv import load_dotenv


def main():
    # .env lives at the project root (backend/'s parent) - a composition-level
    # file alongside docker-compose.yml, not inside the Django tree.
    load_dotenv(os.path.join(os.path.dirname(__file__), '..', '.env'))
    os.environ['DJANGO_SETTINGS_MODULE'] = 'gc_product.settings'

    from django.core.management import execute_from_command_line

    execute_from_command_line(sys.argv)


if __name__ == '__main__':
    main()
