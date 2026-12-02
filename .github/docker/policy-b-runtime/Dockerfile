FROM ubuntu:24.04@sha256:261d8cb462e9e7dba34577fd5e443220b1d9cc650157958bbab4523a5c5124e2

RUN apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 update --error-on=any \
    && DEBIAN_FRONTEND=noninteractive apt-get -o Acquire::Retries=3 -o Acquire::http::Timeout=30 \
       install -y --no-install-recommends python3 openssh-server openssh-client git \
       ca-certificates procps util-linux iproute2 \
    && rm -rf /var/lib/apt/lists/* \
    && rm -f /etc/ssh/ssh_host_*

ENTRYPOINT []
CMD ["/bin/bash"]
