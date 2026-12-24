use ash::vk;

pub(super) fn present_mode_mask(modes: &[vk::PresentModeKHR]) -> u32 {
    let mut mask = 0;
    for mode in modes {
        match *mode {
            vk::PresentModeKHR::FIFO => mask |= 1,
            vk::PresentModeKHR::MAILBOX => mask |= 2,
            vk::PresentModeKHR::IMMEDIATE => mask |= 4,
            _ => {}
        }
    }
    mask
}

pub(super) fn choose_present_mode(
    requested: u32,
    available: &[vk::PresentModeKHR],
) -> vk::PresentModeKHR {
    let preferred = match requested {
        1 => vk::PresentModeKHR::MAILBOX,
        2 => vk::PresentModeKHR::IMMEDIATE,
        _ => vk::PresentModeKHR::FIFO,
    };
    if available.contains(&preferred) {
        preferred
    } else {
        vk::PresentModeKHR::FIFO
    }
}

pub(super) fn present_mode_id(mode: vk::PresentModeKHR) -> u32 {
    match mode {
        vk::PresentModeKHR::FIFO => 0,
        vk::PresentModeKHR::MAILBOX => 1,
        vk::PresentModeKHR::IMMEDIATE => 2,
        _ => u32::MAX,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn maps_requested_present_modes_and_falls_back_to_fifo() {
        let available = [
            vk::PresentModeKHR::FIFO,
            vk::PresentModeKHR::MAILBOX,
            vk::PresentModeKHR::IMMEDIATE,
        ];
        assert_eq!(choose_present_mode(0, &available), vk::PresentModeKHR::FIFO);
        assert_eq!(
            choose_present_mode(1, &available),
            vk::PresentModeKHR::MAILBOX
        );
        assert_eq!(
            choose_present_mode(2, &available),
            vk::PresentModeKHR::IMMEDIATE
        );
        assert_eq!(
            choose_present_mode(99, &available),
            vk::PresentModeKHR::FIFO
        );
        assert_eq!(
            choose_present_mode(1, &[vk::PresentModeKHR::FIFO]),
            vk::PresentModeKHR::FIFO
        );
    }

    #[test]
    fn exposes_supported_modes_as_the_abi_bitmask() {
        assert_eq!(
            present_mode_mask(&[
                vk::PresentModeKHR::FIFO,
                vk::PresentModeKHR::MAILBOX,
                vk::PresentModeKHR::IMMEDIATE,
            ]),
            0b111
        );
        assert_eq!(present_mode_id(vk::PresentModeKHR::FIFO), 0);
        assert_eq!(present_mode_id(vk::PresentModeKHR::MAILBOX), 1);
        assert_eq!(present_mode_id(vk::PresentModeKHR::IMMEDIATE), 2);
    }
}
