def select_device(requested: str) -> str:
    """'auto' and 'mps' use the Apple GPU when available; otherwise CPU."""
    import torch

    return "mps" if requested != "cpu" and torch.backends.mps.is_available() else "cpu"
