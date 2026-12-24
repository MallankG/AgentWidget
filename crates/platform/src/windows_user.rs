//! Current user's SID, used to lock the pipe to this user.

use std::{io, ptr};
use windows_sys::Win32::{
    Foundation::{CloseHandle, LocalFree, HANDLE},
    Security::{
        Authorization::{
            ConvertSidToStringSidW, ConvertStringSecurityDescriptorToSecurityDescriptorW,
            GetSecurityInfo, SDDL_REVISION_1, SE_KERNEL_OBJECT,
        },
        GetTokenInformation, TokenUser, OWNER_SECURITY_INFORMATION, PSECURITY_DESCRIPTOR, PSID,
        TOKEN_QUERY, TOKEN_USER,
    },
    System::Threading::{GetCurrentProcess, OpenProcessToken},
};

/// A security descriptor that only lets the current user in.
pub struct UserOnly(PSECURITY_DESCRIPTOR);

// SAFETY: the descriptor is never changed after creation.
unsafe impl Send for UserOnly {}
unsafe impl Sync for UserOnly {}

impl UserOnly {
    pub fn new() -> io::Result<Self> {
        let sid = current_user_sid()?;
        // Owner: the user. Protected list with one entry: the user has full access.
        let sddl = wide(&format!("O:{sid}D:P(A;;GA;;;{sid})"));
        let mut descriptor = ptr::null_mut();
        // SAFETY: `sddl` is NUL-terminated and the out pointer is valid.
        let ok = unsafe {
            ConvertStringSecurityDescriptorToSecurityDescriptorW(
                sddl.as_ptr(),
                SDDL_REVISION_1,
                &mut descriptor,
                ptr::null_mut(),
            )
        };
        if ok == 0 {
            return Err(io::Error::last_os_error());
        }
        Ok(Self(descriptor))
    }

    pub fn as_ptr(&self) -> PSECURITY_DESCRIPTOR {
        self.0
    }
}

impl Drop for UserOnly {
    fn drop(&mut self) {
        // SAFETY: allocated by the call above, freed once.
        unsafe { LocalFree(self.0) };
    }
}

/// Is this pipe owned by us? Stops another account from posing as the app.
///
/// # Safety
/// `handle` must be a valid open handle.
pub unsafe fn is_owned_by_current_user(handle: HANDLE) -> bool {
    let mut owner: PSID = ptr::null_mut();
    let mut descriptor = ptr::null_mut();
    let status = GetSecurityInfo(
        handle,
        SE_KERNEL_OBJECT,
        OWNER_SECURITY_INFORMATION,
        &mut owner,
        ptr::null_mut(),
        ptr::null_mut(),
        ptr::null_mut(),
        &mut descriptor,
    );
    if status != 0 {
        return false;
    }
    let same = matches!((sid_to_string(owner), current_user_sid()), (Ok(a), Ok(b)) if a == b);
    LocalFree(descriptor);
    same
}

fn current_user_sid() -> io::Result<String> {
    // SAFETY: the buffer is as large and aligned as the OS asks; the token is closed.
    unsafe {
        let mut token = ptr::null_mut();
        if OpenProcessToken(GetCurrentProcess(), TOKEN_QUERY, &mut token) == 0 {
            return Err(io::Error::last_os_error());
        }
        let mut size = 0;
        GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut size);
        let mut buffer = vec![0u64; (size as usize).div_ceil(8).max(1)];
        let ok = GetTokenInformation(
            token,
            TokenUser,
            buffer.as_mut_ptr().cast(),
            size,
            &mut size,
        );
        let error = io::Error::last_os_error();
        CloseHandle(token);
        if ok == 0 {
            return Err(error);
        }
        sid_to_string((*buffer.as_ptr().cast::<TOKEN_USER>()).User.Sid)
    }
}

unsafe fn sid_to_string(sid: PSID) -> io::Result<String> {
    let mut text = ptr::null_mut();
    if ConvertSidToStringSidW(sid, &mut text) == 0 {
        return Err(io::Error::last_os_error());
    }
    let length = (0..).take_while(|i| *text.add(*i) != 0).count();
    let result = String::from_utf16_lossy(std::slice::from_raw_parts(text, length));
    LocalFree(text.cast());
    Ok(result)
}

fn wide(text: &str) -> Vec<u16> {
    text.encode_utf16().chain([0]).collect()
}
