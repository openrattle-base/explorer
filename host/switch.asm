; Switches between the host's stack and the core's. The layout matches `context` in engine.c.
;
; The core runs like a coroutine. engine_enter runs it until it makes a system call that has to wait for
; the host, which is a read of the next request.

extern engine_system_call:proc
extern engine_context:qword

c_rax     equ 0
c_rbx     equ 8
c_rbp     equ 16
c_rsp     equ 24
c_rdi     equ 32
c_rsi     equ 40
c_rdx     equ 48
c_r8      equ 56
c_r9      equ 64
c_r10     equ 72
c_r12     equ 80
c_r13     equ 88
c_r14     equ 96
c_r15     equ 104
c_rip     equ 112
c_flags   equ 120
c_host    equ 128
c_waits   equ 136
c_ymm     equ 160

.code

; void engine_enter(void)
engine_enter proc
    push rbx
    push rbp
    push rdi
    push rsi
    push r12
    push r13
    push r14
    push r15
    sub rsp, 200                    ; ten registers, 32 bytes for a callee, and 8 to align
    movaps [rsp+32], xmm6
    movaps [rsp+48], xmm7
    movaps [rsp+64], xmm8
    movaps [rsp+80], xmm9
    movaps [rsp+96], xmm10
    movaps [rsp+112], xmm11
    movaps [rsp+128], xmm12
    movaps [rsp+144], xmm13
    movaps [rsp+160], xmm14
    movaps [rsp+176], xmm15
    mov rcx, engine_context
    mov [rcx+c_host], rsp
    jmp resume

; Each replaced system call jumps here, with its number in eax and where to go on in r11. Linux lets a
; system call change rcx and r11 and nothing else. The core may keep values below rsp, so nothing is
; pushed on its stack.
engine_trap label near
    public engine_trap
    mov rcx, engine_context
    mov [rcx+c_rax], rax
    mov [rcx+c_rbx], rbx
    mov [rcx+c_rbp], rbp
    mov [rcx+c_rsp], rsp
    mov [rcx+c_rdi], rdi
    mov [rcx+c_rsi], rsi
    mov [rcx+c_rdx], rdx
    mov [rcx+c_r8], r8
    mov [rcx+c_r9], r9
    mov [rcx+c_r10], r10
    mov [rcx+c_r12], r12
    mov [rcx+c_r13], r13
    mov [rcx+c_r14], r14
    mov [rcx+c_r15], r15
    mov [rcx+c_rip], r11
    vmovups ymmword ptr [rcx+c_ymm+0], ymm0
    vmovups ymmword ptr [rcx+c_ymm+32], ymm1
    vmovups ymmword ptr [rcx+c_ymm+64], ymm2
    vmovups ymmword ptr [rcx+c_ymm+96], ymm3
    vmovups ymmword ptr [rcx+c_ymm+128], ymm4
    vmovups ymmword ptr [rcx+c_ymm+160], ymm5
    vmovups ymmword ptr [rcx+c_ymm+192], ymm6
    vmovups ymmword ptr [rcx+c_ymm+224], ymm7
    vmovups ymmword ptr [rcx+c_ymm+256], ymm8
    vmovups ymmword ptr [rcx+c_ymm+288], ymm9
    vmovups ymmword ptr [rcx+c_ymm+320], ymm10
    vmovups ymmword ptr [rcx+c_ymm+352], ymm11
    vmovups ymmword ptr [rcx+c_ymm+384], ymm12
    vmovups ymmword ptr [rcx+c_ymm+416], ymm13
    vmovups ymmword ptr [rcx+c_ymm+448], ymm14
    vmovups ymmword ptr [rcx+c_ymm+480], ymm15
    mov rsp, [rcx+c_host]
    pushfq
    pop qword ptr [rcx+c_flags]
    vzeroupper
    cld
    call engine_system_call
    mov rcx, engine_context
    cmp qword ptr [rcx+c_waits], 0
    jne leave_core

resume:
    vmovups ymm0, ymmword ptr [rcx+c_ymm+0]
    vmovups ymm1, ymmword ptr [rcx+c_ymm+32]
    vmovups ymm2, ymmword ptr [rcx+c_ymm+64]
    vmovups ymm3, ymmword ptr [rcx+c_ymm+96]
    vmovups ymm4, ymmword ptr [rcx+c_ymm+128]
    vmovups ymm5, ymmword ptr [rcx+c_ymm+160]
    vmovups ymm6, ymmword ptr [rcx+c_ymm+192]
    vmovups ymm7, ymmword ptr [rcx+c_ymm+224]
    vmovups ymm8, ymmword ptr [rcx+c_ymm+256]
    vmovups ymm9, ymmword ptr [rcx+c_ymm+288]
    vmovups ymm10, ymmword ptr [rcx+c_ymm+320]
    vmovups ymm11, ymmword ptr [rcx+c_ymm+352]
    vmovups ymm12, ymmword ptr [rcx+c_ymm+384]
    vmovups ymm13, ymmword ptr [rcx+c_ymm+416]
    vmovups ymm14, ymmword ptr [rcx+c_ymm+448]
    vmovups ymm15, ymmword ptr [rcx+c_ymm+480]
    mov rax, [rcx+c_rax]
    mov rbx, [rcx+c_rbx]
    mov rbp, [rcx+c_rbp]
    mov rdi, [rcx+c_rdi]
    mov rsi, [rcx+c_rsi]
    mov rdx, [rcx+c_rdx]
    mov r8, [rcx+c_r8]
    mov r9, [rcx+c_r9]
    mov r10, [rcx+c_r10]
    mov r12, [rcx+c_r12]
    mov r13, [rcx+c_r13]
    mov r14, [rcx+c_r14]
    mov r15, [rcx+c_r15]
    mov r11, [rcx+c_rip]
    push qword ptr [rcx+c_flags]
    popfq
    mov rsp, [rcx+c_rsp]
    jmp r11

; Back to the host. The exception handler also comes here, if the core stops.
engine_leave label near
    public engine_leave
    mov rcx, engine_context
    mov rsp, [rcx+c_host]
leave_core:
    vzeroupper
    movaps xmm6, [rsp+32]
    movaps xmm7, [rsp+48]
    movaps xmm8, [rsp+64]
    movaps xmm9, [rsp+80]
    movaps xmm10, [rsp+96]
    movaps xmm11, [rsp+112]
    movaps xmm12, [rsp+128]
    movaps xmm13, [rsp+144]
    movaps xmm14, [rsp+160]
    movaps xmm15, [rsp+176]
    add rsp, 200
    pop r15
    pop r14
    pop r13
    pop r12
    pop rsi
    pop rdi
    pop rbp
    pop rbx
    ret
engine_enter endp

end
