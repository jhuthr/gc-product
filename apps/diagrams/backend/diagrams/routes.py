from graphcore.public.routes import Catalog


def configure(routes):
    routes.add('/diagrams', 'diagrams.home', catalog=Catalog(
        label='Diagrams', description='Mermaid diagrams, embeddable in documents and anywhere else',
    ))
